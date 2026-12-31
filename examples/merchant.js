// An example of the merchant's side: check the signature, ignore repeats, answer quickly.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import process from 'node:process';

const secret = Buffer.from(process.env.WEBHOOK_SECRET.replace('whsec_', ''), 'base64');
const MAX_AGE_SECONDS = 5 * 60;
const handled = new Set(); // a real shop would keep this in its database

function isGenuine(headers, body) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return false;

  const expected = createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest();
  const received = Buffer.from(String(headers['webhook-signature']).replace('v1,', ''), 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();

  if (!isGenuine(request.headers, body)) {
    console.log('Rejected a message with a wrong signature');
    response.writeHead(401).end();
    return;
  }

  const id = request.headers['webhook-id'];
  if (handled.has(id)) {
    console.log(`Already handled ${id}, ignoring the repeat`);
  } else {
    handled.add(id);
    const { type, data } = JSON.parse(body);
    console.log(`${type}: ${data.amount} ${data.currency} (minor units), transaction ${data.transactionId}`);
  }
  response.writeHead(204).end();
}).listen(4000);
