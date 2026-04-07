import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import { GEONODE_POOL } from './geonode.constants';
import { GeonodeController } from './geonode.controller';
import { GeonodeService } from './geonode.service';

function getGeonodeConnectionString() {
  const directUrl = process.env.GEONODE_DATABASE_URL;

  if (directUrl) {
    return directUrl;
  }

  const host = process.env.GEONODE_GEODATABASE_HOST;
  const port = process.env.GEONODE_GEODATABASE_PORT ?? '5432';
  const database = process.env.GEONODE_GEODATABASE_NAME ?? 'postgres';
  const user = process.env.GEONODE_GEODATABASE_USER;
  const password = process.env.GEONODE_GEODATABASE_PASSWORD;

  if (host && user && password) {
    return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
  }

  return process.env.DATABASE_URL;
}

@Module({
  controllers: [GeonodeController],
  providers: [
    {
      provide: GEONODE_POOL,
      useFactory: () => {
        const connectionString = getGeonodeConnectionString();

        if (!connectionString) {
          throw new Error('GeoNode database connection is not defined');
        }

        return new Pool({
          connectionString,
        });
      },
    },
    GeonodeService,
  ],
})
export class GeonodeModule {}
