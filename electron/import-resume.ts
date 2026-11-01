import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export async function readResume(file: string): Promise<string> {
  if ((await stat(file)).size > 10 * 1024 * 1024) throw new Error('简历文件不能超过 10 MB');
  const extension = path.extname(file).toLowerCase();
  let text: string;
  if (extension === '.pdf') {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: await readFile(file) });
    try { text = (await parser.getText({ first: 30 })).text; } finally { await parser.destroy(); }
  } else if (extension === '.docx') {
    const mammoth = await import('mammoth');
    text = (await mammoth.extractRawText({ path: file })).value;
  } else if (['.txt', '.md'].includes(extension)) text = await readFile(file, 'utf8');
  else throw new Error('支持 PDF、DOCX、TXT 和 Markdown 格式');
  text = text.replace(/\u0000/g, '').trim();
  if (!text) throw new Error('文件中没有可提取的文字；扫描版 PDF 请先 OCR 或直接粘贴文本');
  if (text.length > 30000) throw new Error('提取内容超过 30,000 字符，请精简后粘贴');
  return text;
}
