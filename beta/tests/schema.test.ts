// 本機測試用的 PGlite 沒有 Supabase 的 safeupdate 擴充，這裡直接檢查 SQL 檔：
// 每個 DELETE／UPDATE 都要有 WHERE，而且每個對外函式都有收回 public 權限、開放給 anon。
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) =>
  readFileSync(new URL(`../supabase/${name}`, import.meta.url), 'utf8')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
/** 去掉字串和括號裡的內容 */
function topLevel(stmt: string): string {
  let s = stmt.replace(/'(?:[^']|'')*'/g, "''");
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(/\([^()]*\)/g, ' ');
  }
  return s;
}
/** 檔名 → 至少應該找到幾個 DELETE／UPDATE（少於這個數字代表檢查本身壞了） */
const FILES = { 'schema.sql': 40, 'score.sql': 15, 'test-seed.sql': 20 } as const;

describe.each(Object.entries(FILES))('%s 能在 Supabase 執行', (name, atLeast) => {
  const sql = read(name);

  it('每個 DELETE、UPDATE 都有 WHERE（Supabase 的 safeupdate 會擋下沒有 WHERE 的語句）', () => {
    const stmts = sql.match(/\b(delete\s+from|update)\s+lab\.[\s\S]*?;/gi) ?? [];
    expect(stmts.length).toBeGreaterThanOrEqual(atLeast);
    // 子查詢（括號裡）的 WHERE 不算：要的是這一句自己的 WHERE
    expect(stmts.filter((s) => !/\bwhere\b/i.test(topLevel(s)))).toEqual([]);
    // 沒寫 schema 的也算（所有函式的 search_path 都是空的，本來就不能這樣寫）
    const bare = sql.match(/\b(?:delete\s+from|update)\s+(?!lab\.)(?!set\b)[a-z_]+\s+(?:set|where)\b[^;]*;/gi) ?? [];
    expect(bare).toEqual([]);
  });

  it('不用 TRUNCATE（會鎖住整張表，正在查詢的人要等）', () => {
    expect(sql).not.toMatch(/\btruncate\b/i);
  });

  it('每個函式都固定 search_path；對外的 lab_* 都是 security definer，而且列在權限清單裡', () => {
    const fns = [...sql.matchAll(/create or replace function (public|lab)\.(\w+)\s*\(([\s\S]*?)as \$\$/gi)];
    expect(fns.length).toBeGreaterThan(5);
    for (const [head, schema, fn] of fns) {
      expect(head, fn).toMatch(/set search_path = ''/);
      if (schema === 'public') {
        expect(fn).toMatch(/^lab_/);
        expect(head, fn).toMatch(/security definer/i);
        expect(sql, `${fn} 沒有設定權限`).toMatch(new RegExp(`(?:'|public\\.)${fn}\\([^)]*\\)(?:'| from public)`));
      } else {
        expect(head, fn).not.toMatch(/security definer/i);
      }
    }
  });
});

it('每一個對外函式都有測試呼叫過', () => {
  const dir = new URL('.', import.meta.url);
  const tests = readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && f !== 'schema.test.ts')
    .map((f) => readFileSync(new URL(f, dir), 'utf8'))
    .join('\n');
  const fns = Object.keys(FILES).flatMap((f) => [...read(f).matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]));
  expect(fns.length).toBeGreaterThan(40);
  expect(fns.filter((fn) => !tests.includes(`'${fn}'`))).toEqual([]);
});
