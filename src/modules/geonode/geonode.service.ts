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
      `,
    );

    return {
      schema: safeSchema,
      table: 'denue_inegi_01_procesado',
      relatedTable: 'scian_catalogo',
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
        'No se encontro una columna geometrica para la capa',
      );
    }

    const safeSchema = this.quoteIdentifier(schema);
    const safeTable = this.quoteIdentifier(table);
    const safeGeometryColumn = this.quoteIdentifier(geometryInfo.column_name);
    const targetSrid =
      geometryInfo.srid && geometryInfo.srid > 0 ? geometryInfo.srid : null;

    const geometryExpression =
      targetSrid && inputSrid > 0 && inputSrid !== targetSrid
        ? `ST_Transform(ST_SetSRID(ST_GeomFromText($1), $2), ${targetSrid})`
        : `ST_SetSRID(ST_GeomFromText($1), $2)`;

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
