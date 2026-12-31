import { ApiProperty } from '@nestjs/swagger';
import { IsUrl, MaxLength } from 'class-validator';
import type { DeliveryStatus, WebhookDelivery } from './webhook-delivery.entity.js';

export class SetWebhookRequest {
  @ApiProperty({ example: 'https://shop.example.com/webhooks' })
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true, require_tld: false })
  @MaxLength(2000)
  url: string;
}

export class WebhookResponse {
  @ApiProperty() url: string;
  @ApiProperty({ description: 'Used to check signatures. Shown only once.' }) secret: string;
}

export class WebhookDeliveryResponse {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'payment.received' }) type: string;
  @ApiProperty() transactionId: string;
  @ApiProperty({ enum: ['pending', 'delivered', 'failed'] }) status: DeliveryStatus;
  @ApiProperty() attempts: number;
  @ApiProperty({ type: String, nullable: true }) lastError: string | null;
  @ApiProperty({ type: String, nullable: true }) nextAttemptAt: string | null;
  @ApiProperty() createdAt: string;

  static from(delivery: WebhookDelivery): WebhookDeliveryResponse {
    const { id, type, transactionId, status, attempts, lastError } = delivery;
    return {
      id,
      type,
      transactionId,
      status,
      attempts,
      lastError,
      nextAttemptAt: status === 'pending' ? delivery.nextAttemptAt.toISOString() : null,
      createdAt: delivery.createdAt.toISOString(),
    };
  }
}
