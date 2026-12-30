// 管理員：各組資料、當天時間、其他成績、匯出 Excel、測試情境（待完成）
import type { AdminCtx } from './AdminLive.tsx';
/** 各組資料（事前準備分頁） */
export function MaterialsCard(_: { ctx: AdminCtx }) {
  return null;
}
/** 當天時間與互評期間（事前準備分頁） */
export function EventCard(_: { ctx: AdminCtx }) {
  return null;
}
/** 貼上其他成績、下載 Excel（結算輸出分頁最上面） */
export function ExportCard(_: { ctx: AdminCtx }) {
  return null;
}
/** 測試版：切換情境（每個分頁最上面；pub.event.test 才顯示） */
export function TestBar(_: { ctx: AdminCtx }) {
  return null;
}
