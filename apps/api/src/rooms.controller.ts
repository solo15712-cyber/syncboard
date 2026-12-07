import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CrdtService } from './crdt/crdt.service';
import { PrismaService } from './prisma/prisma.service';

@ApiTags('SyncBoard')
@Controller('api')
export class RoomsController {
  constructor(
    private readonly crdt: CrdtService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('health')
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'syncboard-api', timestamp: new Date().toISOString() };
  }

  @Get('v1/rooms')
  @ApiOperation({ summary: 'List collaborative CRDT rooms with active peer counts' })
  listRooms() {
    return this.crdt.listRooms();
  }

  @Get('v1/rooms/:slug/snapshots')
  @ApiOperation({ summary: 'List persisted PostgreSQL CRDT snapshot versions for a room' })
  getSnapshots(@Param('slug') slug: string) {
    return this.crdt.getSnapshots(slug);
  }

  @Post('v1/rooms/:slug/snapshots')
  @ApiOperation({ summary: 'Persist a manual PostgreSQL CRDT snapshot right now' })
  createSnapshot(@Param('slug') slug: string) {
    return this.crdt.createManualSnapshot(slug);
  }

  @Post('v1/rooms/:slug/snapshots/:snapshotId/restore')
  @ApiOperation({ summary: 'Restore a room to a previous PostgreSQL CRDT snapshot' })
  restoreSnapshot(@Param('slug') slug: string, @Param('snapshotId') snapshotId: string) {
    return this.crdt.restoreSnapshot(slug, snapshotId);
  }

  @Post('v1/rooms/:slug/reset')
  @ApiOperation({ summary: 'Reset room CRDT state to clean seeded board' })
  resetRoom(@Param('slug') slug: string) {
    return this.crdt.resetRoom(slug);
  }
}
