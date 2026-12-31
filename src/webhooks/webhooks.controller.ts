import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiAcceptedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { SetWebhookRequest, WebhookDeliveryResponse, WebhookResponse } from './webhooks.dto.js';
import { WebhooksService } from './webhooks.service.js';

@ApiTags('webhooks')
@Controller()
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Put('accounts/:id/webhook')
  @ApiOkResponse({ type: WebhookResponse })
  set(
    @Param('id', ParseUUIDPipe) accountId: string,
    @Body() body: SetWebhookRequest,
  ): Promise<WebhookResponse> {
    return this.webhooks.setEndpoint(accountId, body.url);
  }

  @Get('accounts/:id/webhook-deliveries')
  @ApiOkResponse({ type: [WebhookDeliveryResponse] })
  async deliveries(
    @Param('id', ParseUUIDPipe) accountId: string,
  ): Promise<WebhookDeliveryResponse[]> {
    const deliveries = await this.webhooks.recentDeliveries(accountId);
    return deliveries.map((delivery) => WebhookDeliveryResponse.from(delivery));
  }

  @Post('webhook-deliveries/:id/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: WebhookDeliveryResponse })
  async resend(@Param('id', ParseUUIDPipe) id: string): Promise<WebhookDeliveryResponse> {
    return WebhookDeliveryResponse.from(await this.webhooks.resend(id));
  }
}
