import { invoke, isTauri } from '@tauri-apps/api/core'

export const desktop = isTauri()
export const notify = (message: string) => {
  window.dispatchEvent(new CustomEvent('dockyard-notice', { detail: message }))
}
export const failure = (error: unknown) => notify(error instanceof Error ? error.message : String(error))
export const pickPath = (folder = true) => invoke<string | null>('pick_path', { folder })
export const importJson = () => invoke<string | null>('import_json')
export const confirmAction = (message: string) => invoke<boolean>('confirm_action', { message })
export async function exportText(filename: string, text: string) {
  if (await invoke<boolean>('export_text', { filename, text })) notify('文件已导出')
}
export async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    notify('已复制到剪贴板')
  } catch (error) { failure(error) }
}
