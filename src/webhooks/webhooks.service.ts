import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccountsService } from '../accounts/accounts.service.js';
import { LedgerError } from '../common/errors.js';
import { newSecret } from './signature.js';
import { WebhookDelivery } from './webhook-delivery.entity.js';
import { WebhookEndpoint } from './webhook-endpoint.entity.js';

@Injectable()
export class WebhooksService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly accounts: AccountsService,
  ) {}

  /** Setting it again replaces the address and the secret, also for messages still waiting. */
  async setEndpoint(accountId: string, url: string): Promise<{ url: string; secret: string }> {
    await this.accounts.get(accountId);
    const endpoint = { url, secret: newSecret() };
    await this.dataSource.manager.upsert(WebhookEndpoint, { accountId, ...endpoint }, ['accountId']);
    return endpoint;
  }

  async recentDeliveries(accountId: string): Promise<WebhookDelivery[]> {
    await this.accounts.get(accountId);
    return this.dataSource.manager.find(WebhookDelivery, {
      where: { accountId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }

  /** The message keeps its id, so a merchant that did receive it can ignore the repeat. */
  async resend(id: string): Promise<WebhookDelivery> {
    const { manager } = this.dataSource;
    const { affected } = await manager
      .createQueryBuilder()
      .update(WebhookDelivery)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: () => 'now()' })
      .where(`id = :id AND status <> 'pending'`, { id })
      .execute();

    const delivery = await manager.findOneBy(WebhookDelivery, { id });
    if (!delivery) throw new LedgerError('DELIVERY_NOT_FOUND', `Delivery ${id} does not exist`);
    if (!affected) throw new LedgerError('DELIVERY_PENDING', `Delivery ${id} is already waiting`);
    return delivery;
  }
}
