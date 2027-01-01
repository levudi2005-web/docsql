import {
  ArrowLeftRight,
  BookOpen,
  Bot,
  Braces,
  FlaskConical,
  FolderKanban,
  Gauge,
  LayoutDashboard,
  Network,
  Sparkles,
  Table2,
  TerminalSquare,
  type LucideIcon,
} from 'lucide-react'
import type { TranslationKey } from './i18n'

/** Every screen the studio can show. Deep-linked through `?view=<id>`. */
export type PageId =
  | 'dashboard'
  | 'projects'
  | 'designer'
  | 'playground'
  | 'converter'
  | 'simulator'
  | 'analyzer'
  | 'docs'

export type NavItem = {
  id: PageId
  labelKey: TranslationKey
  hintKey: TranslationKey
  icon: LucideIcon
}

export type NavGroup = {
  id: string
  labelKey: TranslationKey
  icon: LucideIcon
  items: NavItem[]
}

/**
 * Kiến trúc thông tin của thanh điều hướng ngang (DESIGN_SYSTEM.md §12):
 * đúng 5 nhóm, mỗi nhóm mở menu con. Không thêm mục thứ sáu.
 *   1. Tổng quan        — số liệu và hoạt động
 *   2. Dự án            — danh sách / tạo dự án
 *   3. Thiết kế CSDL    — sơ đồ ERD, bảng, quan hệ, phiên bản
 *   4. Công cụ          — trình SQL, chuyển đổi CSDL, giả lập dữ liệu
 *   5. AI & Tài liệu    — phân tích AI, tài liệu, trợ lý AI
 * Việc của tài khoản (kho cá nhân, cài đặt, trợ giúp, đăng nhập) nằm trong
 * menu tài khoản ở góc phải, không chiếm chỗ trên thanh điều hướng.
 */
export const navGroups: NavGroup[] = [
  {
    id: 'overview',
    labelKey: 'nav.group.overview',
    icon: LayoutDashboard,
    items: [{ id: 'dashboard', labelKey: 'nav.dashboard', hintKey: 'nav.hint.dashboard', icon: Gauge }],
  },
  {
    id: 'projects',
    labelKey: 'nav.group.projects',
    icon: FolderKanban,
    items: [{ id: 'projects', labelKey: 'nav.projects', hintKey: 'nav.hint.projects', icon: FolderKanban }],
  },
  {
    id: 'design',
    labelKey: 'nav.group.design',
    icon: Network,
    items: [{ id: 'designer', labelKey: 'nav.designer', hintKey: 'nav.hint.designer', icon: Table2 }],
  },
  {
    id: 'tools',
    labelKey: 'nav.group.tools',
    icon: Braces,
    items: [
      { id: 'playground', labelKey: 'nav.playground', hintKey: 'nav.hint.playground', icon: TerminalSquare },
      { id: 'converter', labelKey: 'nav.converter', hintKey: 'nav.hint.converter', icon: ArrowLeftRight },
      { id: 'simulator', labelKey: 'nav.simulator', hintKey: 'nav.hint.simulator', icon: FlaskConical },
    ],
  },
  {
    id: 'aiDocs',
    labelKey: 'nav.group.aiDocs',
    icon: Sparkles,
    items: [
      { id: 'analyzer', labelKey: 'nav.analyzer', hintKey: 'nav.hint.analyzer', icon: Bot },
      { id: 'docs', labelKey: 'nav.docs', hintKey: 'nav.hint.docs', icon: BookOpen },
    ],
  },
]

export const pageIds: PageId[] = navGroups.flatMap((group) => group.items.map((item) => item.id))

export const pageLabelKeys: Record<PageId, TranslationKey> = {
  dashboard: 'nav.dashboard',
  projects: 'nav.projects',
  designer: 'nav.designer',
  playground: 'nav.playground',
  converter: 'nav.converter',
  simulator: 'nav.simulator',
  analyzer: 'nav.analyzer',
  docs: 'nav.docs',
}

/** Nhóm đang chứa trang hiện tại — dùng cho chỉ báo trên thanh điều hướng. */
export function groupOfPage(page: PageId): NavGroup | undefined {
  return navGroups.find((group) => group.items.some((item) => item.id === page))
}
