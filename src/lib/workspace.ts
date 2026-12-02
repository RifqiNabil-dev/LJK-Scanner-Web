const TEACHER_CODE_KEY = "teacherCode";
const TEACHER_NAME_KEY = "teacherName";

export interface StoredWorkspace {
  code: string;
  name: string;
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getTeacherCode(): string | null {
  const value = safeStorage()?.getItem(TEACHER_CODE_KEY)?.trim();
  return value ? value : null;
}

export function getStoredWorkspace(): StoredWorkspace | null {
  const code = getTeacherCode();
  if (!code) {
    return null;
  }
  const name = safeStorage()?.getItem(TEACHER_NAME_KEY)?.trim() ?? "";
  return { code, name };
}

export function saveWorkspace(workspace: StoredWorkspace): void {
  const storage = safeStorage();
  storage?.setItem(TEACHER_CODE_KEY, workspace.code);
  storage?.setItem(TEACHER_NAME_KEY, workspace.name);
}

export function clearWorkspace(): void {
  const storage = safeStorage();
  storage?.removeItem(TEACHER_CODE_KEY);
  storage?.removeItem(TEACHER_NAME_KEY);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
