import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import * as XLSX from 'xlsx';
import { PoolClient } from 'pg';
import { ImportExcelDto } from './dto/import-excel.dto';
import { Pool } from 'pg';
import { IdentifyDto } from './dto/identify.dto';
import { SpatialFilterDto } from './dto/spatial-filter.dto';
import { GEONODE_POOL } from './geonode.constants';

@Injectable()
export class GeonodeService implements OnModuleDestroy {
  constructor(@Inject(GEONODE_POOL) private readonly pool: Pool) {}

  private readonly identifierMaxLength = 63;

  private normalizeIdentifier(value: string, fieldName: string) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
      throw new BadRequestException(`${fieldName} no es valido`);
    }

    return value;
  }

  private normalizeLayerName(layer: string) {
    const tableName = layer.startsWith('geonode:') ? layer.slice(8) : layer;

    return this.normalizeIdentifier(tableName, 'layer');
  }

  private quoteIdentifier(value: string) {
    return `"${value.replace(/"/g, '""')}"`;
  }

  private getGeometryExpression(
    inputSrid: number,
    targetSrid: number | null,
    wktParamIndex = 1,
    sridParamIndex = 2,
  ) {
    if (targetSrid && inputSrid > 0 && inputSrid !== targetSrid) {
      return `ST_Transform(ST_SetSRID(ST_GeomFromText($${wktParamIndex}), $${sridParamIndex}), ${targetSrid})`;
    }

    return `ST_SetSRID(ST_GeomFromText($${wktParamIndex}), $${sridParamIndex})`;
  }

  private async getGeometryInfo(schema: string, table: string) {
    const geometryInfoResult = await this.pool.query<{
      column_name: string;
      srid: number | null;
    }>(
      `
        SELECT f_geometry_column AS column_name, srid
        FROM public.geometry_columns
        WHERE f_table_schema = $1 AND f_table_name = $2
        LIMIT 1
      `,
      [schema, table],
    );

    const geometryInfo = geometryInfoResult.rows[0];

    if (!geometryInfo?.column_name) {
      throw new NotFoundException(
        `No se encontro una columna geometrica para la tabla ${table}`,
      );
    }

    return geometryInfo;
  }

  private async getSpatialFilterContext(
    schema: string,
    table: string,
    inputSrid: number,
  ) {
    const geometryInfo = await this.getGeometryInfo(schema, table);

    return {
      geometryColumn: geometryInfo.column_name,
      targetSrid:
        geometryInfo.srid && geometryInfo.srid > 0 ? geometryInfo.srid : null,
      geometryExpression: this.getGeometryExpression(
        inputSrid,
        geometryInfo.srid && geometryInfo.srid > 0 ? geometryInfo.srid : null,
      ),
    };
  }

  private sanitizeColumnName(value: string, index: number) {
    const normalized = value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    const withPrefix = /^[a-z_]/.test(normalized)
      ? normalized
      : `col_${index + 1}`;

    return withPrefix.slice(0, this.identifierMaxLength) || `col_${index + 1}`;
  }

  private normalizeColumnNames(headers: string[]) {
    const usedNames = new Set<string>();

    return headers.map((header, index) => {
      const baseName = this.sanitizeColumnName(header, index);
      let finalName = baseName;
      let suffix = 1;

      while (usedNames.has(finalName)) {
        const suffixText = `_${suffix}`;
        finalName = `${baseName.slice(0, this.identifierMaxLength - suffixText.length)}${suffixText}`;
        suffix += 1;
      }

      usedNames.add(finalName);

      return finalName;
    });
  }

  private inferColumnType(values: unknown[]) {
    const nonEmptyValues = values.filter(
      (value) => value !== null && value !== undefined && value !== '',
    );

    if (nonEmptyValues.length === 0) {
      return 'TEXT';
    }

    if (
      nonEmptyValues.every(
        (value) => typeof value === 'boolean' || value === 'true' || value === 'false',
      )
    ) {
      return 'BOOLEAN';
    }

    if (
      nonEmptyValues.every((value) => {
        if (typeof value === 'number') {
          return Number.isInteger(value);
        }

        return /^-?\d+$/.test(String(value));
      })
    ) {
      return 'BIGINT';
    }

    if (
      nonEmptyValues.every((value) => {
        if (typeof value === 'number') {
          return Number.isFinite(value);
        }

        return /^-?\d+(\.\d+)?$/.test(String(value));
      })
    ) {
      return 'DOUBLE PRECISION';
    }

    if (
      nonEmptyValues.every((value) => {
        if (value instanceof Date) {
          return true;
        }

        const parsed = Date.parse(String(value));
        return !Number.isNaN(parsed);
      })
    ) {
      return 'TIMESTAMP';
    }

    return 'TEXT';
  }

  private transformCellValue(value: unknown, type: string) {
    if (value === null || value === undefined || value === '') {
      return null;
    }

    switch (type) {
      case 'BOOLEAN':
        return value === true || String(value).toLowerCase() === 'true';
      case 'BIGINT':
        return Number.parseInt(String(value), 10);
      case 'DOUBLE PRECISION':
        return Number.parseFloat(String(value));
      case 'TIMESTAMP':
        return value instanceof Date ? value : new Date(String(value));
      default:
        return String(value);
    }
  }

  private async bulkInsertRows(
    client: PoolClient,
    schema: string,
    tableName: string,
    columns: { originalName: string; columnName: string; type: string }[],
    rows: Record<string, unknown>[],
  ) {
    const safeSchema = this.quoteIdentifier(schema);
    const safeTable = this.quoteIdentifier(tableName);
    const safeColumns = columns.map((column) =>
      this.quoteIdentifier(column.columnName),
    );
    const chunkSize = 200;

    for (let start = 0; start < rows.length; start += chunkSize) {
      const chunk = rows.slice(start, start + chunkSize);
      const values: unknown[] = [];
      const placeholders = chunk.map((row, rowIndex) => {
        const rowPlaceholders = columns.map((column, columnIndex) => {
          values.push(this.transformCellValue(row[column.originalName], column.type));
          return `$${rowIndex * columns.length + columnIndex + 1}`;
        });

        return `(${rowPlaceholders.join(', ')})`;
      });

      await client.query(
        `
          INSERT INTO ${safeSchema}.${safeTable} (${safeColumns.join(', ')})
          VALUES ${placeholders.join(', ')}
        `,
        values,
      );
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  async health() {
    const result = await this.pool.query<{
      now: Date;
      current_database: string;
      current_user: string;
    }>('SELECT NOW(), current_database(), current_user');

    return {
      status: 'ok',
      database: result.rows[0]?.current_database,
      user: result.rows[0]?.current_user,
      checkedAt: result.rows[0]?.now,
    };
  }

  async listTables(schema = 'public') {
    const safeSchema = this.normalizeIdentifier(schema, 'schema');
    const result = await this.pool.query<{ table_name: string }>(
      `
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = $1
        ORDER BY table_name ASC
      `,
      [safeSchema],
    );

    return {
      schema: safeSchema,
      tables: result.rows.map((row) => row.table_name),
    };
  }

  async countEstablishmentsByMunicipality(schema = 'public') {
    const safeSchema = this.normalizeIdentifier(schema, 'schema');
    const safeQualifiedMunicipalityTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('municipal_procesado')}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('denue_inegi_01_procesado')}`;

    const result = await this.pool.query<{
      nombre: string;
      total_establecimientos: number;
    }>(
      `
        SELECT
          m.nombre,
          COUNT(d.*)::INTEGER AS total_establecimientos
        FROM ${safeQualifiedMunicipalityTable} m
        LEFT JOIN ${safeQualifiedEstablishmentsTable} d
          ON ST_Within(d.geom, m.geom)
        GROUP BY m.nombre
        ORDER BY total_establecimientos DESC, m.nombre ASC
      `,
    );

    return {
      schema: safeSchema,
      table: 'municipal_procesado',
      relatedTable: 'denue_inegi_01_procesado',
      data: result.rows,
    };
  }

  async countEstablishmentsByMunicipalityFiltered(dto: SpatialFilterDto) {
    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');

    if (!dto.wkt) {
      return this.countEstablishmentsByMunicipality(schema);
    }

    const inputSrid = dto.inputSrid ?? 4326;
    const municipalityTable = 'municipal_procesado';
    const establishmentsTable = 'denue_inegi_01_procesado';
    const safeQualifiedMunicipalityTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(municipalityTable)}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(establishmentsTable)}`;
    const municipalityFilter = await this.getSpatialFilterContext(
      schema,
      municipalityTable,
      inputSrid,
    );
    const establishmentFilter = await this.getSpatialFilterContext(
      schema,
      establishmentsTable,
      inputSrid,
    );
    const safeMunicipalityGeometryColumn = this.quoteIdentifier(
      municipalityFilter.geometryColumn,
    );
    const safeEstablishmentGeometryColumn = this.quoteIdentifier(
      establishmentFilter.geometryColumn,
    );

    const result = await this.pool.query<{
      nombre: string;
      total_establecimientos: number;
    }>(
      `
        SELECT
          m.nombre,
          COUNT(d.*)::INTEGER AS total_establecimientos
        FROM ${safeQualifiedMunicipalityTable} m
        LEFT JOIN ${safeQualifiedEstablishmentsTable} d
          ON ST_Within(d.${safeEstablishmentGeometryColumn}, m.${safeMunicipalityGeometryColumn})
          AND ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
        WHERE ST_Intersects(m.${safeMunicipalityGeometryColumn}, ${municipalityFilter.geometryExpression})
        GROUP BY m.nombre
        ORDER BY total_establecimientos DESC, m.nombre ASC
      `,
      [dto.wkt, inputSrid],
    );

    return {
      schema,
      table: municipalityTable,
      relatedTable: establishmentsTable,
      inputSrid,
      data: result.rows,
    };
  }

  async countEstablishmentsByScian(schema = 'public') {
    const safeSchema = this.normalizeIdentifier(schema, 'schema');
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('denue_inegi_01_procesado')}`;
    const safeQualifiedScianTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('scian_catalogo')}`;

    const result = await this.pool.query<{
      nombre: string;
      cantidad: number;
    }>(
      `
        SELECT
          s.nombre,
          COUNT(*)::INTEGER AS cantidad
        FROM ${safeQualifiedEstablishmentsTable} d
        JOIN ${safeQualifiedScianTable} s
          ON d.codigo_act = s.clave
        GROUP BY s.nombre
        ORDER BY cantidad DESC, s.nombre ASC
        LIMIT 12
      `,
    );

    return {
      schema: safeSchema,
      table: 'denue_inegi_01_procesado',
      relatedTable: 'scian_catalogo',
      data: result.rows,
    };
  }

  async countEstablishmentsByScianFiltered(dto: SpatialFilterDto) {
    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');

    if (!dto.wkt) {
      return this.countEstablishmentsByScian(schema);
    }

    const inputSrid = dto.inputSrid ?? 4326;
    const establishmentsTable = 'denue_inegi_01_procesado';
    const scianTable = 'scian_catalogo';
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(establishmentsTable)}`;
    const safeQualifiedScianTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(scianTable)}`;
    const establishmentFilter = await this.getSpatialFilterContext(
      schema,
      establishmentsTable,
      inputSrid,
    );
    const safeEstablishmentGeometryColumn = this.quoteIdentifier(
      establishmentFilter.geometryColumn,
    );

    const result = await this.pool.query<{
      nombre: string;
      cantidad: number;
    }>(
      `
        SELECT
          s.nombre,
          COUNT(*)::INTEGER AS cantidad
        FROM ${safeQualifiedEstablishmentsTable} d
        JOIN ${safeQualifiedScianTable} s
          ON d.codigo_act = s.clave
        WHERE ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
        GROUP BY s.nombre
        ORDER BY cantidad DESC, s.nombre ASC
        LIMIT 12
      `,
      [dto.wkt, inputSrid],
    );

    return {
      schema,
      table: establishmentsTable,
      relatedTable: scianTable,
      inputSrid,
      data: result.rows,
    };
  }

  async countEstablishmentsByStreet(schema = 'public') {
    const safeSchema = this.normalizeIdentifier(schema, 'schema');
    const safeQualifiedStreetTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('eje_vial_procesado')}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('denue_inegi_01_procesado')}`;

    const result = await this.pool.query<{
      nomvial: string;
      cantidad: number;
    }>(
      `
        SELECT
          e.nomvial,
          COUNT(d.*)::INTEGER AS cantidad
        FROM (
          SELECT DISTINCT nomvial
          FROM ${safeQualifiedStreetTable}
        ) e
        LEFT JOIN ${safeQualifiedEstablishmentsTable} d
          ON UPPER(TRIM(e.nomvial)) = UPPER(TRIM(d.nom_vial))
        GROUP BY e.nomvial
        HAVING COUNT(d.*) > 0
        ORDER BY cantidad DESC, e.nomvial ASC
      `,
    );

    return {
      schema: safeSchema,
      table: 'eje_vial_procesado',
      relatedTable: 'denue_inegi_01_procesado',
      data: result.rows,
    };
  }

  async countEstablishmentsByStreetFiltered(dto: SpatialFilterDto) {
    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');

    if (!dto.wkt) {
      return this.countEstablishmentsByStreet(schema);
    }

    const inputSrid = dto.inputSrid ?? 4326;
    const streetTable = 'eje_vial_procesado';
    const establishmentsTable = 'denue_inegi_01_procesado';
    const safeQualifiedStreetTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(streetTable)}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(establishmentsTable)}`;
    const streetFilter = await this.getSpatialFilterContext(
      schema,
      streetTable,
      inputSrid,
    );
    const establishmentFilter = await this.getSpatialFilterContext(
      schema,
      establishmentsTable,
      inputSrid,
    );
    const safeStreetGeometryColumn = this.quoteIdentifier(streetFilter.geometryColumn);
    const safeEstablishmentGeometryColumn = this.quoteIdentifier(
      establishmentFilter.geometryColumn,
    );

    const result = await this.pool.query<{
      nomvial: string;
      cantidad: number;
    }>(
      `
        SELECT
          e.nomvial,
          COUNT(d.*)::INTEGER AS cantidad
        FROM (
          SELECT DISTINCT nomvial
          FROM ${safeQualifiedStreetTable}
          WHERE ST_Intersects(${safeStreetGeometryColumn}, ${streetFilter.geometryExpression})
        ) e
        LEFT JOIN ${safeQualifiedEstablishmentsTable} d
          ON UPPER(TRIM(e.nomvial)) = UPPER(TRIM(d.nom_vial))
          AND ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
        GROUP BY e.nomvial
        HAVING COUNT(d.*) > 0
        ORDER BY cantidad DESC, e.nomvial ASC
      `,
      [dto.wkt, inputSrid],
    );

    return {
      schema,
      table: streetTable,
      relatedTable: establishmentsTable,
      inputSrid,
      data: result.rows,
    };
  }

  async getKpis(schema = 'public') {
    const safeSchema = this.normalizeIdentifier(schema, 'schema');
    const safeQualifiedMunicipalityTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('municipal_procesado')}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('denue_inegi_01_procesado')}`;
    const safeQualifiedScianTable = `${this.quoteIdentifier(safeSchema)}.${this.quoteIdentifier('scian_catalogo')}`;

    const [
      establishmentsResult,
      municipalitiesResult,
      dominantSectorResult,
    ] = await Promise.all([
      this.pool.query<{ total: number }>(
        `
          SELECT COUNT(*)::INTEGER AS total
          FROM ${safeQualifiedEstablishmentsTable}
        `,
      ),
      this.pool.query<{
        total_municipalities: number;
        active_municipalities: number;
      }>(
        `
          SELECT
            COUNT(DISTINCT m.nombre)::INTEGER AS total_municipalities,
            COUNT(
              DISTINCT CASE
                WHEN EXISTS (
                  SELECT 1
                  FROM ${safeQualifiedEstablishmentsTable} d
                  WHERE ST_Within(d.geom, m.geom)
                ) THEN m.nombre
              END
            )::INTEGER AS active_municipalities
          FROM ${safeQualifiedMunicipalityTable} m
        `,
      ),
      this.pool.query<{
        nombre: string;
        cantidad: number;
      }>(
        `
          SELECT
            s.nombre,
            COUNT(*)::INTEGER AS cantidad
          FROM ${safeQualifiedEstablishmentsTable} d
          JOIN ${safeQualifiedScianTable} s
            ON d.codigo_act = s.clave
          GROUP BY s.nombre
          ORDER BY cantidad DESC, s.nombre ASC
          LIMIT 1
        `,
      ),
    ]);

    const totalEstablishments = establishmentsResult.rows[0]?.total ?? 0;
    const totalMunicipalities = municipalitiesResult.rows[0]?.total_municipalities ?? 0;
    const activeMunicipalities = municipalitiesResult.rows[0]?.active_municipalities ?? 0;
    const dominantSector = dominantSectorResult.rows[0] ?? null;

    const municipalityCoveragePercentage =
      totalMunicipalities > 0
        ? Number(((activeMunicipalities / totalMunicipalities) * 100).toFixed(2))
        : 0;

    const dominantSectorSharePercentage =
      dominantSector && totalEstablishments > 0
        ? Number(((dominantSector.cantidad / totalEstablishments) * 100).toFixed(2))
        : 0;

    return {
      schema: safeSchema,
      unitsVisible: {
        label: 'Unidades visibles',
        value: totalEstablishments,
      },
      municipalitiesWithActivity: {
        label: 'Municipios con actividad',
        value: activeMunicipalities,
        total: totalMunicipalities,
        coveragePercentage: municipalityCoveragePercentage,
      },
      dominantSector: {
        label: 'Sector dominante',
        value: dominantSector?.nombre ?? null,
        establishments: dominantSector?.cantidad ?? 0,
        sharePercentage: dominantSectorSharePercentage,
      },
    };
  }

  async getKpisFiltered(dto: SpatialFilterDto) {
    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');

    if (!dto.wkt) {
      return this.getKpis(schema);
    }

    const inputSrid = dto.inputSrid ?? 4326;
    const municipalityTable = 'municipal_procesado';
    const establishmentsTable = 'denue_inegi_01_procesado';
    const scianTable = 'scian_catalogo';
    const safeQualifiedMunicipalityTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(municipalityTable)}`;
    const safeQualifiedEstablishmentsTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(establishmentsTable)}`;
    const safeQualifiedScianTable = `${this.quoteIdentifier(schema)}.${this.quoteIdentifier(scianTable)}`;
    const municipalityFilter = await this.getSpatialFilterContext(
      schema,
      municipalityTable,
      inputSrid,
    );
    const establishmentFilter = await this.getSpatialFilterContext(
      schema,
      establishmentsTable,
      inputSrid,
    );
    const safeMunicipalityGeometryColumn = this.quoteIdentifier(
      municipalityFilter.geometryColumn,
    );
    const safeEstablishmentGeometryColumn = this.quoteIdentifier(
      establishmentFilter.geometryColumn,
    );

    const [establishmentsResult, municipalitiesResult, dominantSectorResult] =
      await Promise.all([
        this.pool.query<{ total: number }>(
          `
            SELECT COUNT(*)::INTEGER AS total
            FROM ${safeQualifiedEstablishmentsTable} d
            WHERE ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
          `,
          [dto.wkt, inputSrid],
        ),
        this.pool.query<{
          total_municipalities: number;
          active_municipalities: number;
        }>(
          `
            SELECT
              COUNT(DISTINCT m.nombre)::INTEGER AS total_municipalities,
              COUNT(
                DISTINCT CASE
                  WHEN EXISTS (
                    SELECT 1
                    FROM ${safeQualifiedEstablishmentsTable} d
                    WHERE ST_Within(d.${safeEstablishmentGeometryColumn}, m.${safeMunicipalityGeometryColumn})
                    AND ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
                  ) THEN m.nombre
                END
              )::INTEGER AS active_municipalities
            FROM ${safeQualifiedMunicipalityTable} m
            WHERE ST_Intersects(m.${safeMunicipalityGeometryColumn}, ${municipalityFilter.geometryExpression})
          `,
          [dto.wkt, inputSrid],
        ),
        this.pool.query<{
          nombre: string;
          cantidad: number;
        }>(
          `
            SELECT
              s.nombre,
              COUNT(*)::INTEGER AS cantidad
            FROM ${safeQualifiedEstablishmentsTable} d
            JOIN ${safeQualifiedScianTable} s
              ON d.codigo_act = s.clave
            WHERE ST_Intersects(d.${safeEstablishmentGeometryColumn}, ${establishmentFilter.geometryExpression})
            GROUP BY s.nombre
            ORDER BY cantidad DESC, s.nombre ASC
            LIMIT 1
          `,
          [dto.wkt, inputSrid],
        ),
      ]);

    const totalEstablishments = establishmentsResult.rows[0]?.total ?? 0;
    const totalMunicipalities = municipalitiesResult.rows[0]?.total_municipalities ?? 0;
    const activeMunicipalities = municipalitiesResult.rows[0]?.active_municipalities ?? 0;
    const dominantSector = dominantSectorResult.rows[0] ?? null;

    const municipalityCoveragePercentage =
      totalMunicipalities > 0
        ? Number(((activeMunicipalities / totalMunicipalities) * 100).toFixed(2))
        : 0;

    const dominantSectorSharePercentage =
      dominantSector && totalEstablishments > 0
        ? Number(((dominantSector.cantidad / totalEstablishments) * 100).toFixed(2))
        : 0;

    return {
      schema,
      inputSrid,
      unitsVisible: {
        label: 'Unidades visibles',
        value: totalEstablishments,
      },
      municipalitiesWithActivity: {
        label: 'Municipios con actividad',
        value: activeMunicipalities,
        total: totalMunicipalities,
        coveragePercentage: municipalityCoveragePercentage,
      },
      dominantSector: {
        label: 'Sector dominante',
        value: dominantSector?.nombre ?? null,
        establishments: dominantSector?.cantidad ?? 0,
        sharePercentage: dominantSectorSharePercentage,
      },
    };
  }

  async importExcel(
    file: { buffer: Buffer; originalname: string } | undefined,
    dto: ImportExcelDto,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('No se recibio ningun archivo');
    }

    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');
    const tableName = this.normalizeIdentifier(dto.tableName, 'tableName');
    const replaceExisting = dto.replaceExisting === 'true';
    const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: true });
    const selectedSheetName = dto.sheetName ?? workbook.SheetNames[0];
    const sheet = workbook.Sheets[selectedSheetName];

    if (!sheet) {
      throw new BadRequestException('La hoja indicada no existe en el archivo');
    }

    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: null,
      raw: true,
    });

    if (rows.length === 0) {
      throw new BadRequestException('El Excel no contiene filas para importar');
    }

    const headers = Object.keys(rows[0]);

    if (headers.length === 0) {
      throw new BadRequestException('El Excel no contiene encabezados validos');
    }

    const normalizedColumns = this.normalizeColumnNames(headers).map(
      (columnName, index) => ({
        originalName: headers[index],
        columnName,
        type: this.inferColumnType(rows.map((row) => row[headers[index]])),
      }),
    );

    const safeSchema = this.quoteIdentifier(schema);
    const safeTable = this.quoteIdentifier(tableName);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${safeSchema}`);

      if (replaceExisting) {
        await client.query(`DROP TABLE IF EXISTS ${safeSchema}.${safeTable}`);
      }

      const existsResult = await client.query<{ exists: boolean }>(
        `
          SELECT EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = $1 AND table_name = $2
          ) AS "exists"
        `,
        [schema, tableName],
      );

      if (existsResult.rows[0]?.exists) {
        throw new BadRequestException(
          'La tabla ya existe. Usa replaceExisting=true si deseas reemplazarla',
        );
      }

      const createColumnsSql = normalizedColumns
        .map(
          (column) =>
            `${this.quoteIdentifier(column.columnName)} ${column.type} NULL`,
        )
        .join(', ');

      await client.query(
        `
          CREATE TABLE ${safeSchema}.${safeTable} (
            id BIGSERIAL PRIMARY KEY,
            ${createColumnsSql}
          )
        `,
      );

      await this.bulkInsertRows(
        client,
        schema,
        tableName,
        normalizedColumns,
        rows,
      );

      await client.query('COMMIT');

      return {
        message: 'Archivo importado correctamente',
        schema,
        tableName,
        sheetName: selectedSheetName,
        fileName: file.originalname,
        totalRows: rows.length,
        columns: normalizedColumns.map((column) => ({
          source: column.originalName,
          name: column.columnName,
          type: column.type,
        })),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async identify(dto: IdentifyDto) {
    const schema = this.normalizeIdentifier(dto.schema ?? 'public', 'schema');
    const table = this.normalizeLayerName(dto.layer);
    const inputSrid = dto.inputSrid ?? 4326;

    const tableExistsResult = await this.pool.query<{ exists: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = $1 AND table_name = $2
        ) AS "exists"
      `,
      [schema, table],
    );

    if (!tableExistsResult.rows[0]?.exists) {
      throw new NotFoundException('La tabla de la capa no existe');
    }

    const geometryInfo = await this.getGeometryInfo(schema, table);

    const safeSchema = this.quoteIdentifier(schema);
    const safeTable = this.quoteIdentifier(table);
    const safeGeometryColumn = this.quoteIdentifier(geometryInfo.column_name);
    const targetSrid =
      geometryInfo.srid && geometryInfo.srid > 0 ? geometryInfo.srid : null;
    const geometryExpression = this.getGeometryExpression(inputSrid, targetSrid);

    const result = await this.pool.query(
      `
        SELECT *
        FROM ${safeSchema}.${safeTable}
        WHERE ST_Intersects(${safeGeometryColumn}, ${geometryExpression})
      `,
      [dto.wkt, inputSrid],
    );

    return {
      schema,
      layer: dto.layer,
      table,
      geometryColumn: geometryInfo.column_name,
      tableSrid: targetSrid,
      inputSrid,
      total: result.rowCount ?? result.rows.length,
      records: result.rows,
    };
  }
}
