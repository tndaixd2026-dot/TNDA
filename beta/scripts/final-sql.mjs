// 印出正式版的資料庫：schema.sql＋score.sql，名字換成 expo（見 final-names.mjs）。不含測試用的假資料
//   node scripts/final-sql.mjs > final.sql
import { readFileSync } from 'node:fs';
import { finalNames } from './final-names.mjs';

const read = (name) => readFileSync(new URL(`../supabase/${name}`, import.meta.url), 'utf8');
process.stdout.write(finalNames(`${read('schema.sql')}\n${read('score.sql')}`));
