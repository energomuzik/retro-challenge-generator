// esbuild inject-заглушка для Vite-функции import.meta.glob (в смоуке v207 бандлим
// render.ts ради hopTargetOf — ассеты не нужны, достаточно пустого реестра модулей).
export function viteGlobStub() { return {}; }
