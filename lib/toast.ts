export type ToastKind = 'success' | 'error' | 'info';
export interface ToastPayload { id: number; kind: ToastKind; title?: string; message: string; durationMs?: number; }
type Listener = (toast: ToastPayload) => void;
const listeners = new Set<Listener>();
let nextId = 1;
export function showToast(message: string, kind: ToastKind = 'info', title?: string, durationMs = 2800) {
  const payload: ToastPayload = { id: nextId++, kind, title, message, durationMs };
  for (const listener of listeners) listener(payload);
}
export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
