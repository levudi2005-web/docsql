import { DBMS_INFO } from './dbms'
import type { ConversionResult, ReportItem } from './types'

export type AdvisorTopic = 'differences' | 'mapping' | 'risk' | 'replacement' | 'manual'
export type AdvisorLang = 'vi' | 'en'

export type AdvisorResponse = {
  topic: AdvisorTopic
  title: string
  intro: string
  points: Array<{ title: string; text: string }>
  disclaimer: string
}

function L(lang: AdvisorLang, vi: string, en: string) {
  return lang === 'vi' ? vi : en
}

function itemToPoint(item: ReportItem): { title: string; text: string } {
  return {
    title: `${item.title}${item.location ? ` · ${item.location}` : ''}`,
    text: [item.detail, item.suggestion ? `→ ${item.suggestion}` : ''].filter(Boolean).join(' '),
  }
}

export function adviseConversion(result: ConversionResult, topic: AdvisorTopic, lang: AdvisorLang): AdvisorResponse {
  const source = DBMS_INFO[result.sourceDbms]
  const target = DBMS_INFO[result.targetDbms]
  const base = {
    topic,
    disclaimer: L(lang, 'AI chỉ giải thích và đề xuất. Không có thay đổi nào được tự động áp dụng vào mô hình — bạn cần xác nhận trước khi tạo project đích.', 'AI only explains and suggests. Nothing is applied to the model automatically — you must confirm before creating the target project.'),
  }

  if (topic === 'differences') {
    const points: Array<{ title: string; text: string }> = [
      {
        title: L(lang, 'Khác biệt tổng quát', 'General differences'),
        text: L(lang, `${source.label}: ${source.notes.vi} ${target.label}: ${target.notes.vi}`, `${source.label}: ${source.notes.en} ${target.label}: ${target.notes.en}`),
      },
      {
        title: L(lang, 'Tính năng đặc thù', 'DBMS-specific features'),
        text: L(lang, `Tự động tăng: ${source.label} dùng ${source.supports.identity ? 'identity/auto increment' : 'không hỗ trợ'}; ${target.label} dùng ${target.supports.identity ? 'identity' : 'không hỗ trợ'}. ENUM: ${source.supports.enum ? 'có' : 'không'} → ${target.supports.enum ? 'có' : 'không'}. JSON native: ${source.supports.nativeJson ? 'có' : 'không'} → ${target.supports.nativeJson ? 'có' : 'không'}. Partial index: ${source.supports.partialIndex ? 'có' : 'không'} → ${target.supports.partialIndex ? 'có' : 'không'}.`, `Auto increment: ${source.label} uses ${source.supports.identity ? 'identity/auto increment' : 'none'}; ${target.label} uses ${target.supports.identity ? 'identity' : 'none'}. ENUM: ${source.supports.enum ? 'yes' : 'no'} → ${target.supports.enum ? 'yes' : 'no'}. Native JSON: ${source.supports.nativeJson ? 'yes' : 'no'} → ${target.supports.nativeJson ? 'yes' : 'no'}. Partial index: ${source.supports.partialIndex ? 'yes' : 'no'} → ${target.supports.partialIndex ? 'yes' : 'no'}.`),
      },
    ]
    if (result.datatypeMappings.some((mapping) => mapping.classification !== 'compatible')) {
      points.push({
        title: L(lang, 'Kiểu dữ liệu thay đổi', 'Data types changed'),
        text: L(lang, `${result.datatypeMappings.filter((m) => m.classification !== 'compatible').length}/${result.datatypeMappings.length} cột có kiểu đích khác kiểu nguồn.`, `${result.datatypeMappings.filter((m) => m.classification !== 'compatible').length}/${result.datatypeMappings.length} columns have a different target type.`),
      })
    }
    for (const item of result.unsupportedFeatures.slice(0, 4)) points.push(itemToPoint(item))
    return { ...base, title: L(lang, `Giải thích khác biệt ${source.label} → ${target.label}`, `Explaining ${source.label} → ${target.label} differences`), intro: L(lang, `Bạn đang chuyển đổi từ ${source.label} sang ${target.label}. Dưới đây là các khác biệt chính ảnh hưởng đến mô hình.`, `You are converting from ${source.label} to ${target.label}. These are the main differences affecting the model.`), points }
  }

  if (topic === 'mapping') {
    const changed = result.datatypeMappings.filter((mapping) => mapping.classification !== 'compatible')
    const points = changed.slice(0, 12).map((mapping) => ({
      title: `${mapping.table}.${mapping.column} · ${mapping.sourceType} → ${mapping.targetType}`,
      text: `${mapping.note} (${mapping.classification})`,
    }))
    return {
      ...base,
      title: L(lang, 'Đề xuất ánh xạ datatype', 'Suggested datatype mappings'),
      intro: changed.length
        ? L(lang, `${changed.length} cột cần ánh xạ khác kiểu nguồn. Đây là các đề xuất theo thứ tự ưu tiên bảo toàn ngữ nghĩa.`, `${changed.length} columns need non-identical mapping. These suggestions prioritise semantic preservation.`)
        : L(lang, 'Tất cả kiểu dữ liệu đã tương thích trực tiếp, không cần ánh xạ đặc biệt.', 'All data types are directly compatible; no special mapping is needed.'),
      points,
    }
  }

  if (topic === 'risk') {
    const risky = result.relationshipChanges.filter((change) => change.classification !== 'compatible')
    const riskItems = result.items.filter((item) =>
      item.category === 'type'
      && (item.classification === 'modified' || item.classification === 'manual')
      && /json|boolean|tinyint|timestamp|time|uuid|enum|set|unsigned|decimal|oracle|múi giờ|timezone|chard|char|varchar/i.test(`${item.before} ${item.after} ${item.detail}`))
    const points: Array<{ title: string; text: string }> = []
    if (result.mcd.source && result.engineScope.includesMcd) {
      const sourceAssoc = result.sourceModel.conceptual.associations.length
      const targetAssoc = result.targetModel.conceptual.associations.length
      points.push({
        title: L(lang, 'Bản số và ý nghĩa quan hệ', 'Cardinality and relationship semantics'),
        text: sourceAssoc === targetAssoc
          ? L(lang, `MCD được giữ nguyên (${sourceAssoc} quan hệ). Không phát hiện nguy cơ thay đổi ngữ nghĩa ở tầng khái niệm.`, `The conceptual model is preserved (${sourceAssoc} associations). No conceptual semantic risk detected.`)
          : L(lang, `Số quan hệ thay đổi ${sourceAssoc} → ${targetAssoc}; cần rà soát.`, `Association count changed ${sourceAssoc} → ${targetAssoc}; review required.`),
      })
    }
    for (const rel of risky.slice(0, 5)) points.push({ title: `${rel.name} (${rel.cardinality})`, text: `${rel.before} → ${rel.after}. ${rel.note}` })
    for (const item of riskItems.slice(0, 8)) points.push(itemToPoint(item))
    if (points.length === 0) {
      points.push({ title: L(lang, 'Không phát hiện rủi ro lớn', 'No major risk detected'), text: L(lang, 'Các quan hệ và kiểu dữ liệu chính đều tương thích. Vẫn nên kiểm thử dữ liệu thật trước khi triển khai.', 'Core relationships and data types are compatible. Still test with real data before deployment.') })
    }
    return {
      ...base,
      title: L(lang, 'Phát hiện quan hệ có nguy cơ thay đổi ngữ nghĩa', 'Semantic risk detection'),
      intro: L(lang, 'Các điểm dưới đây có thể làm thay đổi hành vi dữ liệu dù cấu trúc bảng giữ nguyên.', 'These points can change data behaviour even when table structure is preserved.'),
      points,
    }
  }

  if (topic === 'replacement') {
    const items = [...result.unsupportedFeatures, ...result.items.filter((item) => item.category === 'type' && item.classification === 'manual')]
    const points = items.slice(0, 10).map(itemToPoint)
    if (!points.length) points.push({ title: L(lang, 'Không có tính năng cần thay thế', 'Nothing needs replacement'), text: L(lang, 'Tất cả tính năng đều được chuyển tự động hoặc tương thích trực tiếp.', 'All features are converted automatically or directly compatible.') })
    return {
      ...base,
      title: L(lang, 'Đề xuất cách thay thế tính năng không tương thích', 'Suggested replacements for incompatible features'),
      intro: L(lang, 'Các đề xuất mang tính tham khảo, giữ nguyên mô hình gốc cho đến khi bạn xác nhận.', 'Suggestions are advisory and keep the source model unchanged until you confirm.'),
      points,
    }
  }

  const manual = result.manualActions.slice(0, 12).map(itemToPoint)
  if (!manual.length) manual.push({ title: L(lang, 'Không có việc thủ công bắt buộc', 'No mandatory manual work'), text: L(lang, 'Bạn có thể xác nhận tạo project đích. Nên chạy thử SQL và kiểm thử dữ liệu.', 'You can confirm creating the target project. Run the SQL and test data first.') })
  return {
    ...base,
    title: L(lang, 'Hướng dẫn xử lý các phần cần viết lại thủ công', 'Guide for manual rewrites'),
    intro: L(lang, `${result.manualActions.length} mục cần bạn xem xét hoặc viết lại theo DBMS đích.`, `${result.manualActions.length} item(s) need your review or a rewrite for the target DBMS.`),
    points: manual,
  }
}
