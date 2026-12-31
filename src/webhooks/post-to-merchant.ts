import { lookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * Merchants choose the address we call, so without this check anyone could make our server send
 * requests to its own private network or to the cloud provider's metadata service.
 */
const PRIVATE_NETWORKS = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE_NETWORKS.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE_NETWORKS.addSubnet(network, prefix, 'ipv6');
}

function assertPublic(address: string): void {
  if (PRIVATE_NETWORKS.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')) {
    throw new Error('The webhook address is on a private network');
  }
}

/** Checks the address that is really connected to, so DNS cannot change between check and use. */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, []);
    try {
      for (const { address } of addresses) assertPublic(address);
    } catch (blocked) {
      return callback(blocked as Error, []);
    }
    const [first] = addresses;
    if (options.all) callback(null, addresses);
    else callback(null, first!.address, first!.family);
  });
};

/** Resolves on any 2xx answer and rejects on everything else. Redirects are not followed. */
export async function postToMerchant(
  target: string,
  message: { body: string; headers: Record<string, string> },
  options: { timeoutMs: number; allowPrivateHosts: boolean },
): Promise<void> {
  const url = new URL(target);
  if (!options.allowPrivateHosts) {
    if (url.protocol !== 'https:') throw new Error('The webhook address must use https');
    // An address written as an IP is never looked up, so check it here.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) assertPublic(host);
  }

  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const status = await new Promise<number>((resolve, reject) => {
    const request = send(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(message.body),
          ...message.headers,
        },
        agent: false,
        signal: AbortSignal.timeout(options.timeoutMs),
        ...(!options.allowPrivateHosts && { lookup: publicOnlyLookup }),
      },
      (response) => {
        response.destroy(); // only the status matters
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
    request.end(message.body);
  });
  if (status < 200 || status > 299) throw new Error(`The merchant answered ${status}`);
}
