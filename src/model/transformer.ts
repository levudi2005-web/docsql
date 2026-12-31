import { DBMS_INFO, type DbmsId } from './dbms'
import { generateSql } from './generator'
import { deriveDfd, deriveLogical, finalizeModel } from './normalizer'
import { parseCanonical, renderType, normalizeTypeDisplay } from './typeMapper'
import type {
  CanonicalType,
  Classification,
  ComparisonSummary,
  ConversionResult,
  ConversionScope,
  DataTypeMapping,
  PreservedFeature,
  RelationshipChange,
  ReportItem,
  UnifiedColumn,
  UnifiedDatabaseModel,
  UnifiedIndex,
  UnifiedTable,
} from './types'
import { lineDiff, uid, cloneModel, safeName } from './utils'
import { validateModelIntegrity, validateSql } from './validator'

export type Lang = 'vi' | 'en'

export type ConvertOptions = {
  targetName?: string
  scope?: ConversionScope
  sourceProjectId?: string
  sourceVersionId?: string
  lang?: Lang
  createdAt?: string
}

function L(lang: Lang, vi: string, en: string): string {
  return lang === 'vi' ? vi : en
}

const CLASS_RANK: Record<Classification, number> = {
  compatible: 0,
  auto: 1,
  modified: 2,
  manual: 3,
  unsupported: 4,
}

function worse(a: Classification, b: Classification): Classification {
  return CLASS_RANK[a] >= CLASS_RANK[b] ? a : b
}

function scopeFlags(scope: ConversionScope) {
  return {
    includesMcd: scope === 'model' || scope === 'project',
    includesMld: scope === 'model' || scope === 'project',
    includesMpd: true,
    includesSql: true,
    includesDfd: scope === 'model' || scope === 'project',
    includesLayout: scope === 'model' || scope === 'project',
  }
}

function resolveCanonical(column: UnifiedColumn, dbms: DbmsId): CanonicalType {
  return column.canonicalType ?? parseCanonical(column.originalType ?? column.dataType, dbms)
}

function fallbackTypeForUnknown(target: DbmsId): string {
  if (target === 'postgresql') return 'TEXT'
  if (target === 'oracle') return 'CLOB'
  if (target === 'sqlserver') return 'NVARCHAR(MAX)'
  if (target === 'sqlite') return 'TEXT'
  return 'LONGTEXT'
}

type TypeConversion = {
  targetType: string
  classification: Classification
  note: string
  targetCanonical: CanonicalType
  extraCheck?: string
}

function convertColumnType(
  sourceColumn: UnifiedColumn,
  canonical: CanonicalType,
  sourceDbms: DbmsId,
  targetDbms: DbmsId,
  tableName: string,
  targetModel: UnifiedDatabaseModel,
  lang: Lang,
): TypeConversion {
  const targetInfo = DBMS_INFO[targetDbms]
  const sourceNorm = normalizeTypeDisplay(sourceColumn.dataType || canonical.raw)
  const effective: CanonicalType = { ...canonical }
  let note = ''
  let forced: Classification | undefined
  let extraCheck: string | undefined
  const enumValues = canonical.enumValues ?? sourceColumn.enumValues ?? []
  let targetType = renderType(effective, targetDbms, { enumValues })

  // 1. Unsigned integer widening / unsigned drop
  if (effective.unsigned && !targetInfo.supports.unsigned) {
    if (effective.kind === 'tinyint') {
      effective.kind = 'smallint'
      effective.unsigned = undefined
      forced = 'modified'
      note = L(lang, 'TINYINT UNSIGNED được nâng thành SMALLINT (không còn UNSIGNED).', 'TINYINT UNSIGNED widened to SMALLINT (unsigned modifier removed).')
    } else if (effective.kind === 'smallint') {
      effective.kind = 'integer'
      effective.unsigned = undefined
      forced = 'modified'
      note = L(lang, 'SMALLINT UNSIGNED được nâng thành INTEGER.', 'SMALLINT UNSIGNED widened to INTEGER.')
    } else if (effective.kind === 'integer') {
      effective.kind = 'bigint'
      effective.unsigned = undefined
      forced = 'modified'
      note = L(lang, 'INT UNSIGNED được nâng thành BIGINT.', 'INT UNSIGNED widened to BIGINT.')
    } else if (effective.kind === 'bigint') {
      effective.kind = 'decimal'
      effective.precision = 20
      effective.scale = 0
      effective.unsigned = undefined
      forced = 'modified'
      note = L(lang, 'BIGINT UNSIGNED vượt miền BIGINT có dấu, được chuyển thành DECIMAL(20,0).', 'BIGINT UNSIGNED exceeds signed BIGINT range and is mapped to DECIMAL(20,0).')
    } else if (['decimal', 'float', 'double'].includes(effective.kind)) {
      effective.unsigned = undefined
      forced = 'modified'
      note = L(lang, 'Thuộc tính UNSIGNED bị bỏ; cần thêm CHECK >= 0 nếu nghiệp vụ yêu cầu.', 'UNSIGNED modifier dropped; add CHECK >= 0 manually if required.')
    }
  }

  // 2. ENUM / SET
  if (effective.kind === 'enum') {
    const isSet = effective.variant === 'set' || canonical.variant === 'set'
    const enumList = enumValues.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ')
    if (targetDbms === 'postgresql') {
      if (isSet) {
        targetType = 'TEXT'
        forced = 'manual'
        note = L(lang, 'SET nhiều giá trị không có tương đương trực tiếp trong PostgreSQL; giữ metadata và cần thiết kế lại (mảng/bảng liên kết).', 'Multi-valued SET has no direct PostgreSQL equivalent; preserved in metadata and requires manual redesign.')
      } else {
        let enumName = ''
        const existing = sourceDbms === 'postgresql' ? sourceColumn.dataType.trim() : ''
        if (existing && sourceModelHasEnum(targetModel, existing)) {
          enumName = existing
          forced = 'compatible'
          note = L(lang, 'Giữ nguyên custom ENUM type.', 'Custom ENUM type preserved.')
        } else {
          const base = safeName(`${tableName}_${sourceColumn.name}`)
          enumName = base
          let suffix = 2
          while (targetModel.enums.some((item) => item.name.toLowerCase() === enumName.toLowerCase())) {
            enumName = `${base}_${suffix}`
            suffix += 1
          }
          targetModel.enums.push({ name: enumName, values: [...enumValues] })
          forced = 'auto'
          note = L(lang, `Tạo custom ENUM type "${enumName}" trong PostgreSQL.`, `Custom PostgreSQL ENUM type "${enumName}" created.`)
        }
        targetType = enumName
      }
    } else if (targetDbms === 'mysql' || targetDbms === 'mariadb') {
      targetType = `${isSet ? 'SET' : 'ENUM'}(${enumList})`
      forced = sourceDbms === 'mysql' || sourceDbms === 'mariadb' ? 'compatible' : 'auto'
      note = isSet
        ? L(lang, 'Giữ nguyên kiểu SET.', 'SET type preserved.')
        : L(lang, 'ENUM được giữ nguyên.', 'ENUM type preserved.')
    } else if (targetDbms === 'sqlite') {
      targetType = 'TEXT'
      if (isSet) {
        forced = 'manual'
        note = L(lang, 'SET nhiều giá trị không có tương đương trong SQLite; cần thiết kế bảng phụ hoặc JSON.', 'Multi-valued SET has no SQLite equivalent; redesign with a child table or JSON.')
      } else {
        extraCheck = `${sourceColumn.name} IN (${enumList})`
        forced = 'auto'
        note = L(lang, 'ENUM chuyển thành TEXT kèm CHECK IN (...).', 'ENUM converted to TEXT with a CHECK IN (...) constraint.')
      }
    } else if (targetDbms === 'sqlserver') {
      targetType = 'NVARCHAR(255)'
      if (isSet) {
        forced = 'manual'
        note = L(lang, 'SET nhiều giá trị cần được chuẩn hoá thủ công trong SQL Server.', 'Multi-valued SET requires manual normalisation in SQL Server.')
      } else {
        extraCheck = `${sourceColumn.name} IN (${enumList})`
        forced = 'auto'
        note = L(lang, 'ENUM chuyển thành NVARCHAR(255) kèm CHECK IN (...).', 'ENUM converted to NVARCHAR(255) with a CHECK IN (...) constraint.')
      }
    } else {
      targetType = 'VARCHAR2(255)'
      if (isSet) {
        forced = 'manual'
        note = L(lang, 'SET nhiều giá trị cần được chuẩn hoá thủ công trong Oracle.', 'Multi-valued SET requires manual normalisation in Oracle.')
      } else {
        extraCheck = `${sourceColumn.name} IN (${enumList})`
        forced = 'auto'
        note = L(lang, 'ENUM chuyển thành VARCHAR2(255) kèm CHECK IN (...).', 'ENUM converted to VARCHAR2(255) with a CHECK IN (...) constraint.')
      }
    }
    return { targetType, classification: forced ?? 'auto', note, targetCanonical: effective, extraCheck }
  }

  // 3. Special semantic rules
  if (effective.kind === 'json') {
    if (targetDbms === 'mysql' && (sourceDbms === 'mariadb')) {
      targetType = 'JSON'
      forced = 'modified'
      note = L(lang, 'MariaDB lưu JSON dưới dạng LONGTEXT; cần kiểm tra dữ liệu hợp lệ trước khi chuyển sang JSON của MySQL.', 'MariaDB stores JSON as LONGTEXT; validate that existing data is valid JSON before moving to MySQL JSON.')
    } else if (targetDbms === 'mysql') {
      targetType = 'JSON'
      if (sourceDbms === 'mysql') {
        forced = 'compatible'
        note = L(lang, 'Giữ nguyên kiểu JSON.', 'Native JSON type preserved.')
      } else {
        forced = 'auto'
        note = L(lang, 'Chuyển sang kiểu JSON của MySQL; cần chuẩn hoá khoá và kiểm tra dữ liệu JSON hợp lệ.', 'Converted to MySQL JSON; normalise keys and validate that existing data is valid JSON.')
      }
    } else if (targetDbms === 'mariadb') {
      targetType = 'LONGTEXT'
      extraCheck = `json_valid(${sourceColumn.name})`
      forced = 'modified'
      note = L(lang, 'JSON chuyển thành LONGTEXT kèm CHECK json_valid(...) (MariaDB JSON alias).', 'JSON converted to LONGTEXT with a CHECK json_valid(...) constraint (MariaDB JSON alias).')
    } else if (targetDbms === 'postgresql') {
      targetType = 'JSONB'
      forced = 'modified'
      note = L(lang, 'JSON chuyển thành JSONB: dạng nhị phân, chuẩn hoá khoá, bỏ trùng khoá và không giữ thứ tự khoá/thứ tự phần tử.', 'JSON converted to JSONB: binary storage, key normalisation, duplicate keys removed and key/array order not preserved.')
    } else if (targetDbms === 'sqlite') {
      targetType = 'TEXT'
      extraCheck = `json_valid(${sourceColumn.name})`
      forced = 'modified'
      note = L(lang, 'JSON chuyển thành TEXT kèm CHECK json_valid(...); cần bật JSON1 để truy vấn JSON.', 'JSON converted to TEXT with CHECK json_valid(...); JSON1 must be available for JSON queries.')
    } else if (targetDbms === 'sqlserver') {
      targetType = 'NVARCHAR(MAX)'
      extraCheck = `ISJSON(${sourceColumn.name}) = 1`
      forced = 'modified'
      note = L(lang, 'JSON chuyển thành NVARCHAR(MAX) kèm CHECK ISJSON(...) = 1; truy vấn JSON dùng JSON_VALUE/OPENJSON.', 'JSON converted to NVARCHAR(MAX) with CHECK ISJSON(...) = 1; use JSON_VALUE/OPENJSON for queries.')
    } else if (targetDbms === 'oracle') {
      targetType = 'CLOB'
      extraCheck = `${sourceColumn.name} IS JSON`
      forced = 'modified'
      note = L(lang, 'JSON chuyển thành CLOB kèm CHECK ... IS JSON; cân nhắc kiểu JSON native trên Oracle 21c+.', 'JSON converted to CLOB with CHECK ... IS JSON; consider native JSON type on Oracle 21c+.')
    }
    return { targetType, classification: forced ?? 'modified', note, targetCanonical: effective, extraCheck }
  }

  if (effective.kind === 'uuid') {
    targetType = renderType(effective, targetDbms)
    if (targetDbms === 'postgresql' || targetDbms === 'sqlserver') {
      forced = sourceDbms === targetDbms ? 'compatible' : 'auto'
      note = L(lang, 'UUID giữ nguyên kiểu native.', 'Native UUID type preserved.')
    } else if (targetDbms === 'oracle') {
      forced = 'modified'
      note = L(lang, 'UUID lưu dạng RAW(16); cần chuyển đổi định dạng khi nhập/xuất.', 'UUID stored as RAW(16); convert representation on import/export.')
    } else {
      forced = 'modified'
      note = L(lang, 'UUID lưu dạng chuỗi/CHAR; cần ràng buộc định dạng nếu cần.', 'UUID stored as text/CHAR; add a format constraint if required.')
    }
    return { targetType, classification: forced, note, targetCanonical: effective }
  }

  if (effective.kind === 'unknown') {
    targetType = fallbackTypeForUnknown(targetDbms)
    return {
      targetType,
      classification: 'manual',
      note: L(lang, `Kiểu "${canonical.raw}" không được hỗ trợ; tạm thay bằng ${targetType} để SQL hợp lệ, kiểu gốc được giữ trong metadata và cần viết lại thủ công.`, `Type "${canonical.raw}" is unsupported; temporarily mapped to ${targetType} for valid SQL. The original type is preserved in metadata and needs a manual rewrite.`),
      targetCanonical: effective,
    }
  }

  // 4. Generic render + default classification
  targetType = renderType(effective, targetDbms, { enumName: undefined, enumValues })
  const targetNorm = normalizeTypeDisplay(targetType)

  if (sourceNorm === targetNorm && !effective.unsigned) {
    return { targetType, classification: forced ?? 'compatible', note: note || L(lang, 'Giữ nguyên kiểu dữ liệu.', 'Data type unchanged.'), targetCanonical: effective, extraCheck }
  }

  let classification: Classification = forced ?? 'auto'
  if (!note) {
    if (effective.kind === 'boolean') {
      classification = forced ?? 'modified'
      note = L(lang, `Boolean được biểu diễn bằng ${targetType} (giá trị 0/1 nếu DBMS đích không có BOOLEAN gốc).`, `Boolean represented as ${targetType} (0/1 values when the target lacks a native BOOLEAN).`)
    } else if (effective.kind === 'char' || effective.kind === 'varchar') {
      if (targetDbms === 'sqlite') {
        classification = 'modified'
        note = L(lang, `Chuỗi có độ dài chuyển thành ${targetType}; SQLite không thực thi giới hạn độ dài.`, `Length-bounded string converted to ${targetType}; SQLite does not enforce length limits.`)
      } else if (targetDbms === 'sqlserver') {
        classification = 'modified'
        note = L(lang, `Chuỗi chuyển thành ${targetType} (Unicode); độ dài được giữ nguyên.`, `String converted to ${targetType} (Unicode); length preserved.`)
      } else if (targetDbms === 'oracle') {
        classification = 'modified'
        note = L(lang, `Chuỗi chuyển thành ${targetType}; Oracle coi chuỗi rỗng '' là NULL, cần rà soát ràng buộc NOT NULL/DEFAULT.`, `String converted to ${targetType}; Oracle treats empty string '' as NULL, review NOT NULL/DEFAULT constraints.`)
      } else if (targetDbms === 'mysql' || targetDbms === 'mariadb') {
        classification = sourceDbms === 'postgresql' || sourceDbms === 'sqlserver' ? 'modified' : 'auto'
        note = classification === 'modified'
          ? L(lang, `Chuỗi Unicode/VARCHAR chuyển thành ${targetType} với charset của bảng; kiểm tra collation và độ dài ký tự.`, `Unicode/VARCHAR string converted to ${targetType} with table charset; verify collation and character length.`)
          : L(lang, `Chuỗi chuyển thành ${targetType}.`, `String converted to ${targetType}.`)
      } else {
        classification = 'auto'
        note = L(lang, `Chuỗi chuyển thành ${targetType}.`, `String converted to ${targetType}.`)
      }
    } else if (effective.kind === 'text') {
      if (targetDbms === 'sqlserver' || targetDbms === 'oracle') {
        classification = 'modified'
        note = L(lang, `Kiểu TEXT chuyển thành ${targetType} (LOB/MAX); cần lưu ý hiệu năng và giới hạn thao tác.`, `TEXT type converted to ${targetType} (LOB/MAX); consider performance and operation limits.`)
      } else if (targetDbms === 'mysql' || targetDbms === 'mariadb') {
        classification = 'modified'
        note = L(lang, `Kiểu TEXT/CLOB chuyển thành ${targetType}; TEXT có giới hạn kích thước tuỳ phiên bản.`, `TEXT/CLOB converted to ${targetType}; TEXT size limits depend on version.`)
      } else {
        classification = 'auto'
        note = L(lang, `Kiểu TEXT chuyển thành ${targetType}.`, `TEXT type converted to ${targetType}.`)
      }
    } else if (effective.kind === 'decimal') {
      if (targetDbms === 'sqlite') {
        classification = 'modified'
        note = L(lang, `DECIMAL/NUMBER chuyển thành ${targetType}; SQLite lưu số thực và không thực thi precision/scale.`, `DECIMAL/NUMBER converted to ${targetType}; SQLite uses floating-point storage and does not enforce precision/scale.`)
      } else if (targetDbms === 'oracle' && sourceDbms !== 'oracle') {
        classification = 'auto'
        note = L(lang, `Số thập phân chuyển thành ${targetType} (NUMBER).`, `Decimal converted to ${targetType} (NUMBER).`)
      } else {
        classification = 'auto'
        note = L(lang, `Số thập phân chuyển thành ${targetType}.`, `Decimal converted to ${targetType}.`)
      }
    } else if (effective.kind === 'binary') {
      classification = targetDbms === 'postgresql' || targetDbms === 'sqlite' ? 'modified' : 'auto'
      note = targetDbms === 'postgresql'
        ? L(lang, 'BINARY(n) chuyển thành BYTEA; ràng buộc độ dài cố định không được thực thi.', 'BINARY(n) converted to BYTEA; fixed-length constraint is not enforced.')
        : targetDbms === 'sqlite'
          ? L(lang, 'BINARY(n) chuyển thành BLOB; độ dài cố định không được thực thi.', 'BINARY(n) converted to BLOB; fixed length is not enforced.')
          : L(lang, `Dữ liệu nhị phân chuyển thành ${targetType}.`, `Binary data converted to ${targetType}.`)
    } else if (effective.kind === 'time') {
      if (targetDbms === 'oracle') {
        classification = 'manual'
        note = L(lang, 'Oracle không có kiểu TIME; chuyển thành VARCHAR2(8) và cần xử lý thời gian thủ công.', 'Oracle has no TIME type; converted to VARCHAR2(8) and time handling needs manual review.')
      } else if (targetDbms === 'sqlite') {
        classification = 'modified'
        note = L(lang, 'TIME chuyển thành TEXT (ISO-8601); cần thống nhất định dạng.', 'TIME converted to TEXT (ISO-8601); standardise the stored format.')
      } else {
        classification = 'auto'
        note = L(lang, `Kiểu TIME chuyển thành ${targetType}.`, `TIME type converted to ${targetType}.`)
      }
    } else if (effective.kind === 'datetime') {
      if (targetDbms === 'sqlite') {
        classification = 'modified'
        note = L(lang, 'DATETIME chuyển thành TEXT; nên lưu ISO-8601 và dùng hàm ngày giờ của SQLite.', 'DATETIME converted to TEXT; store ISO-8601 and use SQLite date/time functions.')
      } else {
        classification = 'auto'
        note = L(lang, `DATETIME chuyển thành ${targetType}.`, `DATETIME converted to ${targetType}.`)
      }
    } else if (effective.kind === 'timestamp') {
      const mysqlTimestamp = (sourceDbms === 'mysql' || sourceDbms === 'mariadb') && /^TIMESTAMP/i.test(sourceNorm)
      if (mysqlTimestamp && effective.withTimeZone) {
        classification = 'modified'
        note = L(lang, `TIMESTAMP của MySQL/MariaDB (lưu UTC, tự chuyển múi giờ) chuyển thành ${targetType}; kiểm tra thời điểm có offset.`, `MySQL/MariaDB TIMESTAMP (UTC storage, session timezone conversion) converted to ${targetType}; verify offset-aware instants.`)
      } else if (sourceDbms === 'postgresql' && effective.withTimeZone && !(targetDbms === 'postgresql' || targetDbms === 'oracle' || targetDbms === 'sqlserver')) {
        classification = 'modified'
        note = L(lang, `TIMESTAMPTZ có múi giờ chuyển thành ${targetType}; thông tin offset sẽ bị chuẩn hoá/mất.`, `TIMESTAMPTZ with time zone converted to ${targetType}; offset information is normalised/lost.`)
      } else if (targetDbms === 'sqlite') {
        classification = 'modified'
        note = L(lang, 'TIMESTAMP chuyển thành TEXT; cần thống nhất định dạng ISO-8601 và múi giờ.', 'TIMESTAMP converted to TEXT; standardise ISO-8601 format and timezone.')
      } else {
        classification = 'auto'
        note = L(lang, `TIMESTAMP chuyển thành ${targetType}.`, `TIMESTAMP converted to ${targetType}.`)
      }
    } else if (effective.kind === 'date') {
      classification = targetDbms === 'sqlite' ? 'modified' : 'auto'
      note = targetDbms === 'sqlite'
        ? L(lang, 'DATE chuyển thành TEXT (ISO-8601 YYYY-MM-DD).', 'DATE converted to TEXT (ISO-8601 YYYY-MM-DD).')
        : L(lang, `DATE chuyển thành ${targetType}.`, `DATE converted to ${targetType}.`)
    } else if (effective.kind === 'xml') {
      classification = targetDbms === 'mysql' || targetDbms === 'mariadb' ? 'modified' : 'auto'
      note = classification === 'modified'
        ? L(lang, 'XML chuyển thành LONGTEXT; không có kiểm tra lược đồ XML native.', 'XML converted to LONGTEXT; no native XML schema validation.')
        : L(lang, `XML chuyển thành ${targetType}.`, `XML converted to ${targetType}.`)
    } else if (effective.kind === 'interval') {
      classification = targetDbms === 'postgresql' || targetDbms === 'oracle' ? 'auto' : 'modified'
      note = classification === 'modified'
        ? L(lang, `INTERVAL chuyển thành ${targetType}; cần xử lý khoảng thời gian thủ công.`, `INTERVAL converted to ${targetType}; interval arithmetic needs manual handling.`)
        : L(lang, `INTERVAL chuyển thành ${targetType}.`, `INTERVAL converted to ${targetType}.`)
    } else if (effective.kind === 'float' || effective.kind === 'double' || effective.kind === 'integer' || effective.kind === 'bigint' || effective.kind === 'smallint' || effective.kind === 'tinyint' || effective.kind === 'blob') {
      classification = 'auto'
      note = L(lang, `Kiểu ${effective.kind.toUpperCase()} chuyển thành ${targetType}.`, `${effective.kind.toUpperCase()} type converted to ${targetType}.`)
    } else {
      classification = 'auto'
      note = L(lang, `Chuyển thành ${targetType}.`, `Converted to ${targetType}.`)
    }
  } else {
    classification = forced ?? classification
  }

  return { targetType, classification, note, targetCanonical: effective, extraCheck }
}

function sourceModelHasEnum(model: UnifiedDatabaseModel, name: string): boolean {
  return model.enums.some((item) => item.name.toLowerCase() === name.toLowerCase())
}

function convertDefault(
  value: string | undefined,
  canonical: CanonicalType,
  targetDbms: DbmsId,
  sourceColumn: UnifiedColumn,
  lang: Lang,
): { value?: string; classification?: Classification; note?: string } {
  if (value === undefined) return {}
  let next = value.trim()
  const lower = next.toLowerCase()
  const isPgCast = next.includes('::')
  if (targetDbms !== 'postgresql' && isPgCast) next = next.replace(/::[A-Za-z_][A-Za-z0-9_ ]*/g, '').trim()

  if (lower === 'now()' || lower === 'current_timestamp()' || lower === 'getdate()' || lower === 'sysdatetime()' || lower === 'sysdate' || lower === 'systimestamp' || /^current_timestamp(\(\d+\))?$/.test(lower) || /^now\(\d*\)$/.test(lower)) {
    return { value: 'CURRENT_TIMESTAMP', classification: 'auto', note: L(lang, 'Hàm thời gian hiện tại được chuẩn hoá thành CURRENT_TIMESTAMP.', 'Current timestamp function normalised to CURRENT_TIMESTAMP.') }
  }

  if (/^(\(?uuid\(\)\)?)$/.test(lower) || lower === 'gen_random_uuid()' || lower === 'newid()' || lower === 'sys_guid()') {
    if (targetDbms === 'postgresql') return { value: 'gen_random_uuid()', classification: 'auto', note: L(lang, 'Default UUID dùng gen_random_uuid() (cần pgcrypto hoặc PostgreSQL 13+).', 'UUID default uses gen_random_uuid() (requires pgcrypto or PostgreSQL 13+).') }
    if (targetDbms === 'sqlserver') return { value: 'NEWID()', classification: 'auto', note: L(lang, 'Default UUID dùng NEWID().', 'UUID default uses NEWID().') }
    if (targetDbms === 'oracle') return { value: 'SYS_GUID()', classification: 'auto', note: L(lang, 'Default UUID dùng SYS_GUID() (trả về RAW, cần chuyển đổi nếu cột là chuỗi).', 'UUID default uses SYS_GUID() (returns RAW; convert if the column is textual).') }
    if (targetDbms === 'mysql' || targetDbms === 'mariadb') return { value: 'UUID()', classification: 'auto', note: L(lang, 'Default UUID dùng UUID().', 'UUID default uses UUID().') }
    return { value: undefined, classification: 'manual', note: L(lang, 'SQLite không có hàm UUID built-in cho DEFAULT; cần sinh UUID ở ứng dụng hoặc trigger.', 'SQLite has no built-in UUID default; generate UUIDs in the application or a trigger.') }
  }

  if (/^nextval\(/i.test(next)) {
    return { value: undefined, classification: 'auto', note: L(lang, 'Default sequence nextval() được thay bằng identity/auto increment.', 'nextval() default replaced by identity/auto increment.') }
  }

  if (canonical.kind === 'boolean') {
    const truthy = ['1', 'true', "'1'", "b'1'", 't']
    const falsy = ['0', 'false', "'0'", "b'0'", 'f']
    const normalized = next.toLowerCase()
    if (truthy.includes(normalized)) {
      return { value: targetDbms === 'postgresql' ? 'TRUE' : '1', classification: 'modified', note: L(lang, 'Giá trị default boolean được chuẩn hoá theo DBMS đích.', 'Boolean default normalised for the target DBMS.') }
    }
    if (falsy.includes(normalized)) {
      return { value: targetDbms === 'postgresql' ? 'FALSE' : '0', classification: 'modified', note: L(lang, 'Giá trị default boolean được chuẩn hoá theo DBMS đích.', 'Boolean default normalised for the target DBMS.') }
    }
  }

  if (/^b'[01]+'$/i.test(next)) {
    return { value: next.slice(2, -1).replace(/^0+$/, '0') || '0', classification: 'modified', note: L(lang, 'Default bit được chuyển thành số.', 'Bit default converted to a number.') }
  }

  if (targetDbms === 'oracle' && (canonical.kind === 'json' || canonical.kind === 'text' || canonical.kind === 'blob')) {
    if (next.toUpperCase().startsWith("'")) {
      return { value: undefined, classification: 'manual', note: L(lang, 'Oracle không hỗ trợ DEFAULT cho LOB theo cách portable; cần xử lý bằng trigger hoặc ứng dụng.', 'Oracle LOB defaults are not portable; handle via trigger or application.') }
    }
  }

  if (sourceColumn.autoIncrement) {
    return { value: undefined, classification: 'auto', note: L(lang, 'Bỏ default cũ vì đã dùng identity/auto increment.', 'Old default removed because identity/auto increment is used.') }
  }

  return { value: next }
}

export function convertModel(sourceInput: UnifiedDatabaseModel, targetDbms: DbmsId, options: ConvertOptions = {}): ConversionResult {
  const lang: Lang = options.lang ?? 'vi'
  const scope: ConversionScope = options.scope ?? 'model'
  const flags = scopeFlags(scope)
  const createdAt = options.createdAt ?? new Date().toISOString()
  const targetName = options.targetName?.trim() || `${sourceInput.name} → ${DBMS_INFO[targetDbms].label}`

  let source = finalizeModel(cloneModel(sourceInput))
  if (source.conceptual.entities.length === 0 && source.tables.length > 0) {
    source = finalizeModel(source, { derive: true, preserveBusinessRules: true })
  }
  const sourceDbms = source.dbms
  const sourceSql = generateSql(source, sourceDbms)
  const targetInfo = DBMS_INFO[targetDbms]

  const targetModel: UnifiedDatabaseModel = {
    id: uid('model'),
    name: targetName,
    dbms: targetDbms,
    version: '1',
    tables: [],
    views: cloneModel(source.views),
    enums: targetDbms === 'postgresql' ? cloneModel(source.enums) : [],
    conceptual: { entities: [], associations: [], businessRules: [] },
    logical: { entities: [], relations: [] },
    metadata: {
      ...cloneModel(source.metadata ?? { unsupported: [] }),
      sourceDbms,
      sourceSql,
      unsupported: cloneModel(source.metadata?.unsupported ?? []),
      preservedStatements: cloneModel(source.metadata?.preservedStatements ?? []),
      layout: cloneModel(source.metadata?.layout ?? {}),
      createdAt,
      updatedAt: createdAt,
      conversion: {
        sourceDbms,
        targetDbms,
        scope,
        convertedAt: createdAt,
        sourceProjectId: options.sourceProjectId,
        sourceVersionId: options.sourceVersionId,
      },
    },
  }

  const items: ReportItem[] = []
  const datatypeMappings: DataTypeMapping[] = []
  const relationshipChanges: RelationshipChange[] = []
  const addItem = (item: ReportItem): ReportItem => {
    items.push(item)
    return item
  }

  // Target tables
  for (const sourceTable of source.tables) {
    const table: UnifiedTable = {
      ...cloneModel(sourceTable),
      columns: [],
      foreignKeys: cloneModel(sourceTable.foreignKeys),
      uniques: cloneModel(sourceTable.uniques),
      checks: cloneModel(sourceTable.checks),
      indexes: [],
      metadata: cloneModel(sourceTable.metadata ?? {}),
    }
    const columnIdMap = new Map<string, UnifiedColumn>()
    const enumChecks: UnifiedTable['checks'] = []

    for (const sourceColumn of sourceTable.columns) {
      const canonical = resolveCanonical(sourceColumn, sourceDbms)
      const conversion = convertColumnType(sourceColumn, canonical, sourceDbms, targetDbms, sourceTable.name, targetModel, lang)
      const targetColumn: UnifiedColumn = {
        ...cloneModel(sourceColumn),
        dataType: conversion.targetType,
        canonicalType: conversion.targetCanonical,
        originalType: sourceColumn.originalType ?? sourceColumn.dataType,
        enumValues: canonical.kind === 'enum' ? canonical.enumValues : sourceColumn.enumValues,
        metadata: cloneModel(sourceColumn.metadata ?? {}),
      }
      let classification = conversion.classification
      let note = conversion.note

      // generated columns
      if (targetColumn.generated) {
        const expression = targetColumn.generated.expression
        if (sourceColumn.generated?.stored !== false && !targetInfo.supports.storedGenerated) {
          targetColumn.generated.stored = false
          classification = worse(classification, 'modified')
          note = `${note} ${L(lang, `Generated column STORED chuyển thành VIRTUAL vì ${targetInfo.label} không hỗ trợ STORED.`, `STORED generated column converted to VIRTUAL because ${targetInfo.label} does not support STORED.`)}`.trim()
        }
        if (sourceColumn.generated?.stored === false && targetDbms === 'postgresql') {
          targetColumn.generated.stored = true
          classification = worse(classification, 'modified')
          note = `${note} ${L(lang, 'Generated column VIRTUAL chuyển thành STORED vì PostgreSQL chỉ hỗ trợ STORED. Biểu thức phải deterministic và không dùng hàm phụ thuộc thời gian.', 'VIRTUAL generated column converted to STORED because PostgreSQL only supports STORED. Expression must be immutable.')}`.trim()
        }
        if (/::|\b(getdate|now|ifnull|isnull|nvl|decode|json_extract|json_value)\s*\(/i.test(expression)) {
          classification = worse(classification, 'manual')
          note = `${note} ${L(lang, 'Biểu thức generated dùng hàm/cú pháp riêng của DBMS nguồn; cần viết lại thủ công.', 'Generated expression uses source-DBMS specific syntax/functions; rewrite manually.')}`.trim()
        }
      }

      // defaults
      const defaultResult = convertDefault(targetColumn.default, canonical, targetDbms, sourceColumn, lang)
      targetColumn.default = defaultResult.value
      if (defaultResult.classification) {
        classification = worse(classification, defaultResult.classification)
        if (defaultResult.note) note = `${note} ${defaultResult.note}`.trim()
      }

      // identity / auto increment
      const originalAutoIncrement = Boolean(sourceColumn.autoIncrement) || ['serial', 'bigserial', 'smallserial'].includes(sourceColumn.canonicalType?.variant ?? '')
      if (originalAutoIncrement) {
        targetColumn.autoIncrement = true
        targetColumn.identity = sourceColumn.identity ?? { seed: 1, increment: 1 }
        if (targetDbms === 'sqlite') {
          const singlePk = sourceTable.primaryKey.length === 1 && sourceTable.primaryKey[0].toLowerCase() === sourceColumn.name.toLowerCase()
          if (!singlePk) {
            classification = worse(classification, 'manual')
            note = `${note} ${L(lang, 'SQLite chỉ hỗ trợ AUTOINCREMENT cho cột INTEGER PRIMARY KEY đơn; cần xử lý thủ công.', 'SQLite only supports AUTOINCREMENT on a single-column INTEGER PRIMARY KEY; manual handling required.')}`.trim()
          } else if (!/^integer$/i.test(conversion.targetType.trim())) {
            targetColumn.dataType = 'INTEGER'
          }
        }
        if ((targetDbms === 'mysql' || targetDbms === 'mariadb')) {
          const isKeyed = sourceTable.primaryKey.some((name) => name.toLowerCase() === sourceColumn.name.toLowerCase())
            || sourceTable.uniques.some((unique) => unique.columns.some((name) => name.toLowerCase() === sourceColumn.name.toLowerCase()))
            || sourceTable.indexes.some((index) => index.columns.some((name) => name.toLowerCase() === sourceColumn.name.toLowerCase()))
          if (!isKeyed) {
            classification = worse(classification, 'manual')
            note = `${note} ${L(lang, `${targetInfo.label} yêu cầu cột AUTO_INCREMENT phải là khoá hoặc có index; cần bổ sung index.`, `${targetInfo.label} requires an AUTO_INCREMENT column to be a key or indexed; add an index manually.`)}`.trim()
          }
        }
      }

      // ON UPDATE CURRENT_TIMESTAMP
      const onUpdate = sourceColumn.metadata?.onUpdate
      if (onUpdate && !targetInfo.supports.onUpdateTimestamp) {
        const featureItem = addItem({
          id: `feat_onupdate_${sourceColumn.id}`,
          category: 'feature',
          classification: 'unsupported',
          title: L(lang, `ON UPDATE ${String(onUpdate)} không được hỗ trợ`, `ON UPDATE ${String(onUpdate)} is not supported`),
          detail: L(lang, `${targetInfo.label} không có cú pháp ON UPDATE trên cột. Thuộc tính được giữ trong metadata; cần trigger để tương đương.`, `${targetInfo.label} has no column-level ON UPDATE clause. The attribute is kept in metadata; a trigger is required for equivalent behaviour.`),
          location: `${sourceTable.name}.${sourceColumn.name}`,
          before: `ON UPDATE ${String(onUpdate)}`,
          after: L(lang, 'Giữ trong metadata, cần trigger', 'Preserved in metadata, trigger required'),
          suggestion: L(lang, `Tạo trigger BEFORE UPDATE trên ${sourceTable.name} để gán ${sourceColumn.name} = CURRENT_TIMESTAMP khi có thay đổi.`, `Create a BEFORE UPDATE trigger on ${sourceTable.name} to set ${sourceColumn.name} = CURRENT_TIMESTAMP on change.`),
        })
        void featureItem
      }

      // enum / json extra checks
      if (conversion.extraCheck && !enumChecks.some((check) => check.expression === conversion.extraCheck)) {
        enumChecks.push({
          id: `chk_conv_${sourceColumn.id}`,
          name: `ck_${sourceTable.name}_${sourceColumn.name}_conv`,
          expression: conversion.extraCheck,
        })
      }

      // source column check: flag dialect casts
      if (targetColumn.check && targetDbms !== 'postgresql' && /::/.test(targetColumn.check)) {
        classification = worse(classification, 'manual')
        note = `${note} ${L(lang, 'CHECK constraint chứa cú pháp cast :: của PostgreSQL; cần viết lại.', 'CHECK constraint contains PostgreSQL :: cast syntax; rewrite manually.')}`.trim()
      }

      table.columns.push(targetColumn)
      columnIdMap.set(sourceColumn.name.toLowerCase(), targetColumn)

      const mapping: DataTypeMapping = {
        id: `map_${sourceColumn.id}`,
        table: sourceTable.name,
        column: sourceColumn.name,
        tableId: sourceTable.id,
        columnId: sourceColumn.id,
        sourceType: sourceColumn.dataType,
        targetType: conversion.targetType,
        classification,
        note,
      }
      datatypeMappings.push(mapping)
      addItem({
        id: `type_${sourceColumn.id}`,
        category: 'type',
        classification,
        title: `${sourceTable.name}.${sourceColumn.name}`,
        detail: note,
        location: `${sourceTable.name}.${sourceColumn.name}`,
        before: sourceColumn.dataType,
        after: conversion.targetType,
        suggestion: classification === 'manual' || classification === 'unsupported'
          ? L(lang, `Rà soát thủ công ${sourceTable.name}.${sourceColumn.name} trước khi chạy SQL.`, `Review ${sourceTable.name}.${sourceColumn.name} manually before running the SQL.`)
          : undefined,
      })
    }

    table.checks.push(...enumChecks)

    // primary key flags after transformation
    for (const pk of table.primaryKey) {
      const col = table.columns.find((column) => column.name.toLowerCase() === pk.toLowerCase())
      if (col) {
        col.primaryKey = true
        col.nullable = false
      }
    }
    for (const column of table.columns) {
      if (column.primaryKey && !table.primaryKey.some((pk) => pk.toLowerCase() === column.name.toLowerCase())) {
        table.primaryKey.push(column.name)
      }
    }

    // FK actions normalisation
    for (const fk of table.foreignKeys) {
      if (targetDbms === 'sqlserver') {
        if (fk.onDelete === 'RESTRICT') fk.onDelete = 'NO ACTION'
        if (fk.onUpdate === 'RESTRICT') fk.onUpdate = 'NO ACTION'
      }
    }

    // Indexes
    for (const sourceIndex of sourceTable.indexes) {
      const idx: UnifiedIndex = cloneModel(sourceIndex)
      if (idx.kind === 'fulltext' || idx.kind === 'spatial') {
        if (targetDbms === 'mysql' || targetDbms === 'mariadb') {
          table.indexes.push(idx)
        } else {
          const preserved = (table.metadata?.preservedIndexes as UnifiedIndex[] | undefined) ?? []
          preserved.push(cloneModel(sourceIndex))
          table.metadata = { ...(table.metadata ?? {}), preservedIndexes: preserved }
          const featureItem = addItem({
            id: `feat_index_${sourceIndex.id}`,
            category: 'feature',
            classification: 'manual',
            title: L(lang, `Index ${sourceIndex.kind?.toUpperCase()} "${sourceIndex.name}" cần xử lý thủ công`, `Index ${sourceIndex.kind?.toUpperCase()} "${sourceIndex.name}" requires manual handling`),
            detail: L(lang, `${targetInfo.label} không hỗ trợ CREATE ${sourceIndex.kind?.toUpperCase()} INDEX theo cú pháp nguồn. Index gốc được giữ trong metadata của bảng ${sourceTable.name}.`, `${targetInfo.label} does not support the source CREATE ${sourceIndex.kind?.toUpperCase()} INDEX syntax. The original index is preserved in the metadata of table ${sourceTable.name}.`),
            location: `${sourceTable.name}.${sourceIndex.name}`,
            before: `CREATE ${sourceIndex.kind?.toUpperCase()} INDEX ${sourceIndex.name} (${sourceIndex.columns.join(', ')})`,
            after: L(lang, 'Giữ trong metadata, chưa tạo trong SQL đích', 'Preserved in metadata, not created in target SQL'),
            suggestion: targetDbms === 'postgresql'
              ? L(lang, 'Dùng GIN index trên to_tsvector(...) cho full-text; cân nhắc pg_trgm cho tìm kiếm mờ.', 'Use a GIN index on to_tsvector(...) for full-text; consider pg_trgm for fuzzy search.')
              : targetDbms === 'sqlite'
                ? L(lang, 'Dùng bảng ảo FTS5 hoặc index thường kết hợp LIKE; SQLite không có FULLTEXT index built-in.', 'Use an FTS5 virtual table or a regular index with LIKE; SQLite has no built-in FULLTEXT index.')
                : L(lang, `Thiết kế lại index ${sourceIndex.name} theo tính năng tìm kiếm của ${targetInfo.label}.`, `Redesign index ${sourceIndex.name} using ${targetInfo.label} search features.`),
          })
          void featureItem
        }
        continue
      }
      if (idx.predicate && !targetInfo.supports.partialIndex) {
        const predicate = idx.predicate
        idx.predicate = undefined
        idx.metadata = { ...(idx.metadata ?? {}), originalPredicate: predicate, predicateRemoved: true }
        table.indexes.push(idx)
        addItem({
          id: `warn_index_predicate_${sourceIndex.id}`,
          category: 'warning',
          classification: 'modified',
          title: L(lang, `Partial index "${sourceIndex.name}" chuyển thành index thường`, `Partial index "${sourceIndex.name}" converted to a regular index`),
          detail: L(lang, `${targetInfo.label} không hỗ trợ partial index WHERE; index vẫn được tạo nhưng không lọc theo điều kiện (${predicate}).`, `${targetInfo.label} does not support partial index WHERE clauses; the index is created without the filter (${predicate}).`),
          location: `${sourceTable.name}.${sourceIndex.name}`,
          before: `WHERE ${predicate}`,
          after: L(lang, 'Bỏ điều kiện lọc, giữ trong metadata', 'Filter removed, preserved in metadata'),
          suggestion: L(lang, 'Cân nhắc index trên cột biểu thức hoặc trigger/partition thay thế.', 'Consider an expression index or partitioning as an alternative.'),
        })
      } else if (idx.predicate && (targetDbms === 'sqlserver' || targetDbms === 'postgresql' || targetDbms === 'sqlite' || targetDbms === 'oracle')) {
        table.indexes.push(idx)
      } else {
        table.indexes.push(idx)
      }
    }

    // Table check casts
    for (const check of table.checks) {
      if (targetDbms !== 'postgresql' && /::/.test(check.expression)) {
        addItem({
          id: `warn_check_${check.id}`,
          category: 'warning',
          classification: 'manual',
          title: L(lang, `CHECK constraint trên ${sourceTable.name} dùng cú pháp cast ::`, `CHECK constraint on ${sourceTable.name} uses PostgreSQL :: cast syntax`),
          detail: L(lang, `Biểu thức "${check.expression}" cần được viết lại theo ${targetInfo.label}.`, `Expression "${check.expression}" needs a rewrite for ${targetInfo.label}.`),
          location: sourceTable.name,
          before: check.expression,
          suggestion: L(lang, 'Thay ::type bằng CAST(... AS type) hoặc hàm tương đương của DBMS đích.', 'Replace ::type with CAST(... AS type) or an equivalent target function.'),
        })
      }
    }

    // Preserve source table unsupported metadata flags
    targetModel.tables.push(table)
  }

  // remove target enums that are not referenced if target is PG (keep source custom defs used)
  if (targetDbms === 'postgresql') {
    const used = new Set<string>()
    for (const table of targetModel.tables) {
      for (const column of table.columns) {
        if (column.canonicalType?.kind === 'enum') used.add(column.dataType.toLowerCase())
      }
    }
    targetModel.enums = targetModel.enums.filter((item) => used.has(item.name.toLowerCase()))
  }

  // Source preserved features translation
  const skippedFeatureKeys = new Set(['column.onUpdate', 'column.set', 'column.unknownType', 'index.fulltext', 'index.spatial'])
  for (const feature of source.metadata?.unsupported ?? []) {
    if (skippedFeatureKeys.has(feature.feature)) continue
    translateFeature(feature, targetDbms, lang, addItem)
  }

  // Preserved raw statements warnings
  const preservedStatements = source.metadata?.preservedStatements ?? []
  if (preservedStatements.length > 0) {
    addItem({
      id: `warn_preserved_statements_${source.id}`,
      category: 'warning',
      classification: 'manual',
      title: L(lang, `${preservedStatements.length} câu lệnh SQL không chuyển đổi tự động`, `${preservedStatements.length} SQL statement(s) not converted automatically`),
      detail: L(lang, 'Các câu lệnh gốc được lưu trong metadata.preservedStatements của project đích để tham khảo và viết lại thủ công.', 'The original statements are stored in metadata.preservedStatements of the target project for reference and manual rewriting.'),
      before: preservedStatements.slice(0, 3).join(' | ').slice(0, 400),
      after: L(lang, 'Giữ trong metadata', 'Preserved in metadata'),
      suggestion: L(lang, 'Mở metadata.preservedStatements và viết lại theo cú pháp DBMS đích.', 'Open metadata.preservedStatements and rewrite using target DBMS syntax.'),
    })
  }

  // Source/target preserved statements, metadata flags remain intact on target.
  targetModel.metadata.unsupported = cloneModel(source.metadata?.unsupported ?? [])
  targetModel.metadata.preservedStatements = cloneModel(preservedStatements)
  targetModel.metadata.updatedAt = createdAt

  // Relationship changes from physical FKs and conceptual N:N associations
  const sourceTableByName = new Map(source.tables.map((table) => [table.name.toLowerCase(), table]))
  const targetTableByName = new Map(targetModel.tables.map((table) => [table.name.toLowerCase(), table]))
  const mappingByColumnId = new Map(datatypeMappings.map((mapping) => [mapping.columnId, mapping]))
  const sourceConcept = source.conceptual
  for (const sourceTable of source.tables) {
    const targetTable = targetTableByName.get(sourceTable.name.toLowerCase())
    for (const fk of sourceTable.foreignKeys) {
      const parentSource = sourceTableByName.get(fk.refTable.toLowerCase())
      const parentTarget = targetTableByName.get(fk.refTable.toLowerCase())
      if (!parentSource || !parentTarget || !targetTable) continue
      const beforeCols = fk.columns.map((col) => {
        const sourceCol = sourceTable.columns.find((item) => item.name.toLowerCase() === col.toLowerCase())
        return sourceCol ? sourceCol.dataType : '?'
      })
      const beforeParentCols = fk.refColumns.map((col) => {
        const sourceCol = parentSource.columns.find((item) => item.name.toLowerCase() === col.toLowerCase())
        return sourceCol ? sourceCol.dataType : '?'
      })
      const afterCols = fk.columns.map((col) => {
        const targetCol = targetTable.columns.find((item) => item.name.toLowerCase() === col.toLowerCase())
        return targetCol ? targetCol.dataType : '?'
      })
      const afterParentCols = fk.refColumns.map((col) => {
        const targetCol = parentTarget.columns.find((item) => item.name.toLowerCase() === col.toLowerCase())
        return targetCol ? targetCol.dataType : '?'
      })
      let classification: Classification = 'compatible'
      for (const col of fk.columns) {
        const sourceCol = sourceTable.columns.find((item) => item.name.toLowerCase() === col.toLowerCase())
        if (!sourceCol) continue
        const mapping = mappingByColumnId.get(sourceCol.id)
        if (mapping) classification = worse(classification, mapping.classification)
      }
      const association = sourceConcept.associations.find((assoc) => assoc.id === `assoc_${fk.id}`)
      const cardinality = association?.cardinality ?? '1:N'
      const before = `${parentSource.name}(${beforeParentCols.join(', ')}) → ${sourceTable.name}(${beforeCols.join(', ')}) [${cardinality}]`
      const after = `${parentTarget.name}(${afterParentCols.join(', ')}) → ${targetTable.name}(${afterCols.join(', ')}) [${cardinality}]`
      relationshipChanges.push({
        id: `rel_${fk.id}`,
        name: fk.name ?? `${parentSource.name}_${sourceTable.name}`,
        source: parentSource.name,
        target: sourceTable.name,
        cardinality,
        before,
        after,
        classification: association && flags.includesMcd ? classification : worse(classification, 'auto'),
        note: classification === 'compatible'
          ? L(lang, 'Quan hệ, khoá ngoại và bản số được giữ nguyên.', 'Relationship, foreign key and cardinality preserved.')
          : L(lang, 'Quan hệ được giữ nguyên; kiểu cột khoá ngoại đã được ánh xạ theo DBMS đích.', 'Relationship preserved; foreign key column types were mapped to the target DBMS.'),
      })
    }
  }
  for (const association of sourceConcept.associations) {
    if (!association.junctionTableId) continue
    const junction = source.tables.find((table) => table.id === association.junctionTableId)
    if (!junction) continue
    const targetJunction = targetTableByName.get(junction.name.toLowerCase())
    if (!targetJunction) continue
    const sourceEntity = sourceConcept.entities.find((entity) => entity.id === association.sourceEntityId)
    const targetEntity = sourceConcept.entities.find((entity) => entity.id === association.targetEntityId)
    const colMappings = junction.columns.map((col) => mappingByColumnId.get(col.id)).filter(Boolean) as DataTypeMapping[]
    let classification: Classification = 'compatible'
    for (const mapping of colMappings) classification = worse(classification, mapping.classification)
    relationshipChanges.push({
      id: `rel_nn_${junction.id}`,
      name: association.name,
      source: sourceEntity?.name ?? association.sourceEntityId,
      target: targetEntity?.name ?? association.targetEntityId,
      cardinality: 'N:N',
      before: `N:N qua bảng ${junction.name}`,
      after: `N:N qua bảng ${targetJunction.name}`,
      classification,
      note: L(lang, 'Quan hệ N:N được bảo toàn thông qua bảng trung gian đã chuyển đổi.', 'N:N relationship preserved through the converted junction table.'),
    })
  }

  // Conceptual / logical / DFD / layout handling by scope
  if (flags.includesMcd) {
    targetModel.conceptual = cloneModel(source.conceptual)
    // Keep target positions aligned with target tables
    for (const entity of targetModel.conceptual.entities) {
      if (!entity.tableId) continue
      const targetTable = targetModel.tables.find((table) => table.id === entity.tableId)
      if (targetTable?.position) entity.position = { ...targetTable.position }
    }
    for (const association of targetModel.conceptual.associations) {
      if (!association.junctionTableId) continue
      const targetTable = targetModel.tables.find((table) => table.id === association.junctionTableId)
      if (targetTable?.position) association.position = { ...targetTable.position }
    }
  } else {
    targetModel.conceptual = { entities: [], associations: [], businessRules: [] }
  }

  if (flags.includesMld) {
    targetModel.logical = deriveLogical(targetModel, targetModel.conceptual)
  } else {
    targetModel.logical = { entities: [], relations: [] }
  }

  if (flags.includesDfd) {
    targetModel.dfd = source.dfd ? cloneModel(source.dfd) : deriveDfd(targetModel, targetModel.conceptual)
  } else {
    delete targetModel.dfd
  }

  if (!flags.includesLayout) {
    targetModel.metadata.layout = {}
    for (const table of targetModel.tables) delete table.position
    for (const entity of targetModel.conceptual.entities) delete entity.position
    for (const association of targetModel.conceptual.associations) delete association.position
    if (targetModel.dfd) for (const node of targetModel.dfd.nodes) delete node.position
  } else if (source.metadata?.layout) {
    targetModel.metadata.layout = cloneModel(source.metadata.layout)
  }

  if (scope === 'sql' || scope === 'schema') {
    // SQL/schema scopes do not persist project-specific presentation metadata
    targetModel.metadata.layout = {}
    delete targetModel.dfd
  }

  // Generate target SQL and validate with target dialect parser
  const targetSql = generateSql(targetModel, targetDbms)
  const validation = validateSql(targetSql, targetDbms, targetModel)
  const modelIssues = validateModelIntegrity(targetModel)
  for (const issue of modelIssues) {
    if (issue.severity === 'error') validation.errors.push(issue)
    else if (issue.severity === 'warning') validation.warnings.push(issue)
    else validation.info.push(issue)
  }
  validation.valid = validation.errors.length === 0
  if (!validation.valid) {
    addItem({
      id: `validation_failed_${targetDbms}`,
      category: 'warning',
      classification: 'manual',
      title: L(lang, 'SQL đích chưa vượt qua kiểm tra parser', 'Target SQL failed parser validation'),
      detail: `${validation.errors.map((issue) => issue.message).join(' ')}`,
      suggestion: L(lang, 'Xem tab SQL để kiểm tra lỗi và xử lý các mục cần viết lại thủ công.', 'Open the SQL tab to inspect errors and resolve manual items.'),
    })
  }

  // Comparisons
  const mcd = buildMcdComparison(source, targetModel, flags.includesMcd, items, lang)
  const mld = buildMldComparison(source, targetModel, flags.includesMld, items, lang)
  const mpd = buildMpdComparison(source, targetModel, datatypeMappings, items, lang)
  const sqlDiff = lineDiff(sourceSql, targetSql)

  // Enrich mapping items with warnings suggestions / manual actions handled by filters
  const uniqueItems = dedupeItems(items)
  const counts: Record<Classification, number> = { compatible: 0, auto: 0, modified: 0, unsupported: 0, manual: 0 }
  for (const item of uniqueItems) counts[item.classification] += 1

  const unsupportedFeatures = uniqueItems.filter((item) => item.category === 'feature' && (item.classification === 'unsupported' || item.classification === 'manual'))
  const warnings = uniqueItems.filter((item) =>
    item.category === 'warning'
    || item.classification === 'modified'
    || item.classification === 'unsupported'
    || item.classification === 'manual')
  const manualActions = uniqueItems.filter((item) => item.classification === 'manual' || item.classification === 'unsupported')

  const aiSummary = buildAiSummary(uniqueItems, counts, validation, flags, lang)

  return {
    id: uid('conv'),
    createdAt,
    sourceDbms,
    targetDbms,
    scope,
    sourceProjectId: options.sourceProjectId,
    sourceVersionId: options.sourceVersionId,
    targetName,
    sourceModel: source,
    targetModel,
    sourceSql,
    targetSql,
    mcd,
    mld,
    mpd,
    sqlDiff,
    datatypeMappings,
    relationshipChanges,
    items: uniqueItems,
    unsupportedFeatures,
    warnings,
    manualActions,
    validation,
    counts,
    engineScope: flags,
    aiSummary,
  }
}


function translateFeature(
  feature: PreservedFeature,
  targetDbms: DbmsId,
  lang: Lang,
  addItem: (item: ReportItem) => ReportItem,
): ReportItem | undefined {
  const targetInfo = DBMS_INFO[targetDbms]
  const mysqlFamily = targetDbms === 'mysql' || targetDbms === 'mariadb'
  const makeManual = (title: string, detail: string, suggestion: string): ReportItem => addItem({
    id: `feat_${feature.id}`,
    category: 'feature',
    classification: 'manual',
    title,
    detail,
    location: feature.location,
    before: feature.raw ?? feature.detail,
    after: L(lang, 'Giữ trong metadata, cần xử lý thủ công', 'Preserved in metadata, manual action required'),
    suggestion,
  })
  const makeUnsupported = (title: string, detail: string, suggestion: string): ReportItem => addItem({
    id: `feat_${feature.id}`,
    category: 'feature',
    classification: 'unsupported',
    title,
    detail,
    location: feature.location,
    before: feature.raw ?? feature.detail,
    after: L(lang, 'Giữ trong metadata và báo cảnh báo', 'Preserved in metadata with warning'),
    suggestion,
  })

  switch (feature.feature) {
    case 'table.engine':
      if (mysqlFamily) return undefined
      return makeUnsupported(
        L(lang, `Storage engine không áp dụng cho ${targetInfo.label}`, `Storage engine does not apply to ${targetInfo.label}`),
        L(lang, `Thuộc tính ENGINE của bảng ${feature.location} được giữ trong metadata (table.metadata.engine) nhưng không có trong SQL đích.`, `ENGINE attribute of table ${feature.location} is kept in metadata (table.metadata.engine) but is not emitted in target SQL.`),
        L(lang, 'Không cần thay thế; kiểm tra chiến lược lưu trữ/index của DBMS đích nếu cần.', 'No replacement needed; review target storage/index strategy if required.'),
      )
    case 'table.charset':
    case 'table.collation':
      if (mysqlFamily) return undefined
      return makeManual(
        L(lang, `Thuộc tính ${feature.feature.split('.')[1]} cần chọn lại cho ${targetInfo.label}`, `${feature.feature.split('.')[1]} attribute must be chosen for ${targetInfo.label}`),
        L(lang, `Bảng ${feature.location} dùng ${feature.raw ?? feature.detail}. Giá trị gốc được giữ trong metadata; cần đặt collation/charset tương đương cho DBMS đích để so sánh chuỗi đúng.`, `Table ${feature.location} used ${feature.raw ?? feature.detail}. The original value is kept in metadata; configure an equivalent collation/charset in the target DBMS for correct string comparison.`),
        targetDbms === 'postgresql'
          ? L(lang, 'Chọn locale/collation khi tạo database (ví dụ ICU locale) và thêm COLLATE cho cột nếu cần.', 'Choose the database locale/collation (for example an ICU locale) and add COLLATE to columns if needed.')
          : L(lang, 'Kiểm tra collation mặc định của DBMS đích và cấu hình theo yêu cầu nghiệp vụ.', 'Check the target DBMS default collation and configure per business requirements.'),
      )
    case 'table.partitioning':
      return makeManual(
        L(lang, 'Partitioning cần thiết kế lại', 'Partitioning needs manual redesign'),
        L(lang, `Bảng ${feature.location} có mệnh đề partitioning. Cấu trúc gốc được giữ trong metadata nhưng không được chuyển tự động.`, `Table ${feature.location} uses a partitioning clause. The original definition is kept in metadata but not converted automatically.`),
        L(lang, `Thiết kế lại partition theo cú pháp native partitioning của ${targetInfo.label}.`, `Redesign partitioning using ${targetInfo.label} native partitioning syntax.`),
      )
    case 'column.set':
      return makeManual(
        L(lang, 'Kiểu SET nhiều giá trị cần chuẩn hoá', 'Multi-valued SET type needs normalisation'),
        L(lang, `Cột ${feature.location} dùng kiểu SET. Giá trị gốc được giữ trong metadata; cần chuyển sang bảng liên kết, mảng hoặc JSON.`, `Column ${feature.location} uses a SET type. The original definition is kept in metadata; migrate to a child table, array or JSON.`),
        L(lang, 'Tạo bảng liên kết nhiều-nhiều hoặc cột JSON/array tuỳ nhu cầu truy vấn.', 'Create a many-to-many child table or a JSON/array column depending on query needs.'),
      )
    case 'type.custom':
      return makeManual(
        L(lang, `Custom type "${feature.location}" cần chuyển đổi thủ công`, `Custom type "${feature.location}" requires manual conversion`),
        L(lang, `Định nghĩa "${feature.raw ?? feature.detail}" được giữ trong metadata nhưng chưa được ánh xạ sang DBMS đích.`, `Definition "${feature.raw ?? feature.detail}" is kept in metadata but was not mapped to the target DBMS.`),
        L(lang, 'Tạo type/domain tương đương hoặc thay bằng kiểu cơ bản kèm CHECK constraint.', 'Create an equivalent type/domain or replace with a base type plus CHECK constraint.'),
      )
    case 'statement.trigger':
    case 'statement.function':
    case 'statement.procedure':
    case 'statement.sequence':
      return makeManual(
        L(lang, `Câu lệnh ${feature.feature.split('.')[1].toUpperCase()} cần viết lại`, `${feature.feature.split('.')[1].toUpperCase()} statement needs a rewrite`),
        L(lang, `Đối tượng ${feature.location} được giữ nguyên trong metadata.preservedStatements nhưng không được chuyển sang ngôn ngữ thủ tục của ${targetInfo.label}.`, `Object ${feature.location} is preserved in metadata.preservedStatements but is not converted to ${targetInfo.label} procedural language.`),
        targetDbms === 'postgresql'
          ? L(lang, 'Viết lại bằng PL/pgSQL; trigger dùng hàm trigger + CREATE TRIGGER. Sequence có thể thay bằng identity.', 'Rewrite in PL/pgSQL; triggers use a trigger function + CREATE TRIGGER. Sequences can usually be replaced by identity.')
          : targetDbms === 'sqlserver'
            ? L(lang, 'Viết lại bằng T-SQL (trigger, stored procedure). Sequence dùng CREATE SEQUENCE hoặc IDENTITY.', 'Rewrite in T-SQL (triggers, stored procedures). Use CREATE SEQUENCE or IDENTITY for sequences.')
            : targetDbms === 'oracle'
              ? L(lang, 'Viết lại bằng PL/SQL; sequence có thể giữ nguyên cú pháp Oracle.', 'Rewrite in PL/SQL; Oracle sequences can keep Oracle syntax.')
              : L(lang, 'Viết lại theo cú pháp thủ tục/trigger của DBMS đích hoặc xử lý ở tầng ứng dụng.', 'Rewrite using target DBMS procedural/trigger syntax or handle in the application layer.'),
      )
    default:
      return makeUnsupported(
        L(lang, `Tính năng "${feature.feature}" không được hỗ trợ`, `Feature "${feature.feature}" is not supported`),
        feature.detail,
        L(lang, 'Giữ trong metadata nguồn và xử lý thủ công nếu cần.', 'Preserved in source metadata; handle manually if needed.'),
      )
  }
}

function dedupeItems(items: ReportItem[]): ReportItem[] {
  const seen = new Set<string>()
  const result: ReportItem[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    result.push(item)
  }
  return result
}

function buildMcdComparison(
  source: UnifiedDatabaseModel,
  target: UnifiedDatabaseModel,
  included: boolean,
  items: ReportItem[],
  lang: Lang,
): ComparisonSummary {
  const unchanged: string[] = []
  const changes: ReportItem[] = []
  if (!included) return { source: source.conceptual as unknown as UnifiedDatabaseModel, target: target.conceptual as unknown as UnifiedDatabaseModel, unchanged, changes }
  const s = source.conceptual
  const t = target.conceptual
  const attributeCount = s.entities.reduce((sum, entity) => sum + entity.attributes.length, 0)
  const equalCounts = s.entities.length === t.entities.length
    && attributeCount === t.entities.reduce((sum, entity) => sum + entity.attributes.length, 0)
    && s.associations.length === t.associations.length
    && s.businessRules.length === t.businessRules.length
  if (equalCounts) {
    unchanged.push(L(lang, `Giữ nguyên ${s.entities.length} thực thể, ${attributeCount} thuộc tính, ${s.associations.length} quan hệ và ${s.businessRules.length} quy tắc nghiệp vụ.`, `Preserved ${s.entities.length} entities, ${attributeCount} attributes, ${s.associations.length} associations and ${s.businessRules.length} business rules.`))
    const cardinalities = new Map<string, number>()
    for (const association of s.associations) cardinalities.set(association.cardinality, (cardinalities.get(association.cardinality) ?? 0) + 1)
    const cardinalityText = [...cardinalities.entries()].map(([key, value]) => `${key} ×${value}`).join(', ')
    if (cardinalityText) unchanged.push(L(lang, `Bản số giữ nguyên: ${cardinalityText}.`, `Cardinalities preserved: ${cardinalityText}.`))
    if (s.businessRules.length) unchanged.push(L(lang, 'Ý nghĩa mô hình khái niệm không bị thay đổi.', 'Conceptual model semantics were not altered.'))
  } else {
    const change = {
      id: `mcd_change_${source.id}`,
      category: 'mcd' as const,
      classification: 'modified' as const,
      title: L(lang, 'MCD có khác biệt giữa nguồn và đích', 'MCD differs between source and target'),
      detail: L(lang, `Nguồn: ${s.entities.length} thực thể / ${s.associations.length} quan hệ. Đích: ${t.entities.length} thực thể / ${t.associations.length} quan hệ.`, `Source: ${s.entities.length} entities / ${s.associations.length} associations. Target: ${t.entities.length} entities / ${t.associations.length} associations.`),
    }
    items.push(change)
    changes.push(change)
  }
  return { source: source as unknown as UnifiedDatabaseModel, target: target as unknown as UnifiedDatabaseModel, unchanged, changes }
}

function buildMldComparison(
  source: UnifiedDatabaseModel,
  target: UnifiedDatabaseModel,
  included: boolean,
  items: ReportItem[],
  lang: Lang,
): ComparisonSummary {
  const unchanged: string[] = []
  const changes: ReportItem[] = []
  if (!included) return { source: source as unknown as UnifiedDatabaseModel, target: target as unknown as UnifiedDatabaseModel, unchanged, changes }
  const s = source.logical
  const t = target.logical
  const nnSource = s.relations.filter((relation) => relation.type === 'N:N').length
  const nnTarget = t.relations.filter((relation) => relation.type === 'N:N').length
  if (s.entities.length === t.entities.length && s.relations.length === t.relations.length && nnSource === nnTarget) {
    unchanged.push(L(lang, `Giữ nguyên ${t.entities.length} thực thể logic và ${t.relations.length} quan hệ logic.`, `Preserved ${t.entities.length} logical entities and ${t.relations.length} logical relations.`))
    if (nnSource) unchanged.push(L(lang, `${nnSource} quan hệ N:N vẫn được biểu diễn qua bảng trung gian.`, `${nnSource} N:N relationship(s) remain represented by junction tables.`))
    const fkCount = t.relations.filter((relation) => relation.type !== 'N:N').length
    unchanged.push(L(lang, `Khoá chính/khoá ngoại được kiểm tra trên ${fkCount} quan hệ 1:1 và 1:N.`, `Primary/foreign keys validated across ${fkCount} 1:1 and 1:N relations.`))
  } else {
    const change = {
      id: `mld_change_${source.id}`,
      category: 'mld' as const,
      classification: 'modified' as const,
      title: L(lang, 'MLD có khác biệt giữa nguồn và đích', 'MLD differs between source and target'),
      detail: L(lang, `Nguồn: ${s.entities.length} thực thể / ${s.relations.length} quan hệ. Đích: ${t.entities.length} thực thể / ${t.relations.length} quan hệ.`, `Source: ${s.entities.length} entities / ${s.relations.length} relations. Target: ${t.entities.length} entities / ${t.relations.length} relations.`),
    }
    items.push(change)
    changes.push(change)
  }
  return { source: source as unknown as UnifiedDatabaseModel, target: target as unknown as UnifiedDatabaseModel, unchanged, changes }
}

function buildMpdComparison(
  source: UnifiedDatabaseModel,
  target: UnifiedDatabaseModel,
  mappings: DataTypeMapping[],
  items: ReportItem[],
  lang: Lang,
): ComparisonSummary {
  const unchanged: string[] = []
  const changes: ReportItem[] = []
  const targetByName = new Map(target.tables.map((table) => [table.name.toLowerCase(), table]))
  for (const sourceTable of source.tables) {
    const targetTable = targetByName.get(sourceTable.name.toLowerCase())
    if (!targetTable) {
      const change: ReportItem = {
        id: `mpd_missing_${sourceTable.id}`,
        category: 'mpd',
        classification: 'manual',
        title: L(lang, `Bảng ${sourceTable.name} bị thiếu ở đích`, `Table ${sourceTable.name} missing in target`),
        detail: L(lang, 'Không tìm thấy bảng tương ứng trong mô hình vật lý đích.', 'No matching table was found in the target physical model.'),
        location: sourceTable.name,
      }
      items.push(change)
      changes.push(change)
      continue
    }
    const tableMappings = mappings.filter((mapping) => mapping.tableId === sourceTable.id)
    const changed = tableMappings.filter((mapping) => mapping.classification !== 'compatible')
    const fkBefore = sourceTable.foreignKeys.length
    const fkAfter = targetTable.foreignKeys.length
    const idxBefore = sourceTable.indexes.length
    const idxAfter = targetTable.indexes.length
    const checksBefore = sourceTable.checks.length
    const checksAfter = targetTable.checks.length
    if (changed.length === 0 && fkBefore === fkAfter && idxBefore === idxAfter && checksBefore === checksAfter) {
      unchanged.push(L(lang, `Bảng ${sourceTable.name}: ${sourceTable.columns.length} cột, ${fkBefore} khoá ngoại, ${idxBefore} index giữ nguyên.`, `Table ${sourceTable.name}: ${sourceTable.columns.length} columns, ${fkBefore} foreign keys, ${idxBefore} indexes preserved.`))
    } else {
      let classification: Classification = 'auto'
      for (const mapping of changed) classification = worse(classification, mapping.classification)
      const details: string[] = []
      if (changed.length) details.push(L(lang, `${changed.length}/${tableMappings.length} cột đổi kiểu dữ liệu`, `${changed.length}/${tableMappings.length} columns change data type`))
      if (fkBefore !== fkAfter) details.push(L(lang, `khoá ngoại ${fkBefore} → ${fkAfter}`, `foreign keys ${fkBefore} → ${fkAfter}`))
      if (idxBefore !== idxAfter) details.push(L(lang, `index ${idxBefore} → ${idxAfter}`, `indexes ${idxBefore} → ${idxAfter}`))
      if (checksBefore !== checksAfter) details.push(L(lang, `CHECK ${checksBefore} → ${checksAfter}`, `CHECK constraints ${checksBefore} → ${checksAfter}`))
      const change: ReportItem = {
        id: `mpd_table_${sourceTable.id}`,
        category: 'mpd',
        classification,
        title: L(lang, `Bảng ${sourceTable.name}: ${changed.length} cột thay đổi`, `Table ${sourceTable.name}: ${changed.length} column(s) changed`),
        detail: details.join(' · '),
        location: sourceTable.name,
      }
      items.push(change)
      changes.push(change)
    }
  }
  return { source: source as unknown as UnifiedDatabaseModel, target: target as unknown as UnifiedDatabaseModel, unchanged, changes }
}

function buildAiSummary(
  items: ReportItem[],
  counts: Record<Classification, number>,
  validation: ConversionResult['validation'],
  flags: ReturnType<typeof scopeFlags>,
  lang: Lang,
): string[] {
  const lines: string[] = []
  if (flags.includesMcd) {
    lines.push(L(lang, 'MCD được sao chép nguyên vẹn: thực thể, thuộc tính, quan hệ, bản số và quy tắc nghiệp vụ không bị thay đổi.', 'The conceptual model is copied verbatim: entities, attributes, associations, cardinalities and business rules are unchanged.'))
  }
  if (counts.modified > 0) {
    lines.push(L(lang, `${counts.modified} mục được chuyển tự động nhưng làm thay đổi chi tiết kỹ thuật (kiểu dữ liệu, ràng buộc hoặc cách lưu trữ); nên xem lại các mục này trước khi triển khai.`, `${counts.modified} item(s) are converted automatically but change technical details (types, constraints or storage); review them before deployment.`))
  }
  if (counts.manual + counts.unsupported > 0) {
    lines.push(L(lang, `${counts.manual + counts.unsupported} mục cần xử lý thủ công hoặc không tương thích; mô hình gốc và metadata vẫn được bảo toàn.`, `${counts.manual + counts.unsupported} item(s) require manual handling or are incompatible; the source model and metadata are preserved.`))
  }
  if (items.some((item) => item.category === 'type' && /json/i.test(item.before ?? ''))) {
    lines.push(L(lang, 'Rủi ro ngữ nghĩa JSON: các DBMS xử lý thứ tự khoá, trùng khoá, kiểu số và truy vấn JSON khác nhau; cần kiểm thử dữ liệu thực tế.', 'JSON semantic risk: DBMS engines differ on key order, duplicate keys, numeric types and JSON querying; test with real data.'))
  }
  if (items.some((item) => item.category === 'type' && /timestamp|time zone|múi giờ/i.test((item.before ?? '') + ' ' + item.detail))) {
    lines.push(L(lang, 'Rủi ro múi giờ: MySQL TIMESTAMP lưu UTC và tự chuyển theo session; PostgreSQL/others dùng TIMESTAMPTZ/TIMESTAMP rõ ràng. Kiểm tra giá trị biên.', 'Timezone risk: MySQL TIMESTAMP stores UTC and converts by session; PostgreSQL/others use explicit TIMESTAMPTZ/TIMESTAMP. Check boundary values.'))
  }
  if (validation.valid) {
    lines.push(L(lang, `SQL đích đã vượt qua parser ${validation.dialect} (${validation.parsedTables} bảng, ${validation.checkedStatements} câu lệnh).`, `Target SQL passed the ${validation.dialect} parser (${validation.parsedTables} tables, ${validation.checkedStatements} statements).`))
  } else {
    lines.push(L(lang, `SQL đích còn ${validation.errors.length} lỗi kiểm tra; xem chi tiết trong tab SQL và xử lý các mục thủ công.`, `Target SQL still has ${validation.errors.length} validation error(s); inspect the SQL tab and resolve manual items.`))
  }
  lines.push(L(lang, 'AI chỉ đưa ra giải thích và đề xuất; không tự sửa mô hình hoặc áp dụng chuyển đổi khi chưa có xác nhận của bạn.', 'AI only provides explanations and suggestions; it never modifies the model or applies the conversion without your confirmation.'))
  return lines
}

export function classifyLabelKey(classification: Classification): string {
  return `conv.class.${classification}`
}

