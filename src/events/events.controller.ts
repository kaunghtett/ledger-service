import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { DataSource, MoreThan } from 'typeorm';
import { PageQuery } from '../common/page-query.dto.js';
import { LedgerEvent } from './ledger-event.entity.js';

class LedgerEventResponse {
  @ApiProperty() sequence: string;
  @ApiProperty({ example: 'transfer.posted' }) type: string;
  @ApiProperty({ description: 'The account or transaction the event is about' }) subjectId: string;
  @ApiProperty({ type: Object }) payload: object;
  @ApiProperty() createdAt: string;
}

@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(private readonly dataSource: DataSource) {}

  /** Oldest first, so a reader can follow the record from any point. */
  @Get()
  @ApiOkResponse({ type: [LedgerEventResponse] })
  async list(@Query() page: PageQuery): Promise<LedgerEventResponse[]> {
    const events = await this.dataSource.manager.find(LedgerEvent, {
      where: { sequence: MoreThan(page.cursor ?? '0') },
      order: { sequence: 'ASC' },
      take: page.limit,
    });
    return events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() }));
  }
}
