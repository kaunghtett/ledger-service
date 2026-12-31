import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { PageQuery } from '../common/page-query.dto.js';
import { AccountEntryResponse, AccountResponse, OpenAccountRequest } from './accounts.dto.js';
import { AccountsService } from './accounts.service.js';

@ApiTags('accounts')
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Post()
  @ApiCreatedResponse({ type: AccountResponse })
  async open(@Body() body: OpenAccountRequest): Promise<AccountResponse> {
    const { name, type, currency } = body;
    return AccountResponse.from(await this.accounts.open({ name, type, currency }));
  }

  @Get(':id')
  @ApiOkResponse({ type: AccountResponse })
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<AccountResponse> {
    return AccountResponse.from(await this.accounts.get(id));
  }

  @Get(':id/entries')
  @ApiOkResponse({ type: [AccountEntryResponse] })
  async entries(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() page: PageQuery,
  ): Promise<AccountEntryResponse[]> {
    return (await this.accounts.entries(id, page)).map((entry) => AccountEntryResponse.from(entry));
  }
}
