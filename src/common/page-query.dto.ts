import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/** Keyset pagination: the cursor is the last id already seen, so pages stay stable while rows are added. */
export class PageQuery {
  @ApiPropertyOptional({ description: 'Id of the last item on the previous page', example: '42' })
  @IsOptional()
  @Matches(/^\d{1,18}$/, { message: 'cursor must be a numeric id' })
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
}
