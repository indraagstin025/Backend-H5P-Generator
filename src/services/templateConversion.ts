import { promises as fs } from "node:fs";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import { isPowerPointAvailable, renderWithPowerPoint } from "../converter/renderer.js";
import { convertToPngZip, isOnlyOfficeConfigured } from "../converter/onlyoffice.js";
import { tmpRoot } from "./storage.js";
import { validateSourceFileContent } from "./uploadValidator.js";

export async function renderTemplatePptx(file: Express.Multer.File): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(tmpRoot(), "template-convert-"));
  const source = path.join(dir, "source.pptx");
  await fs.writeFile(source, file.buffer);
  await validateSourceFileContent(source, file.originalname);
  const images: Record<string, Uint8Array> = {};
  if (isPowerPointAvailable()) {
    const files = await renderWithPowerPoint(source, dir);
    for (let i = 0; i < files.length; i++) images[`slide-${i + 1}.jpg`] = await fs.readFile(files[i]);
  } else if (isOnlyOfficeConfigured()) {
    const entries = unzipSync(await convertToPngZip(source, file.originalname, "pptx"));
    const names = Object.keys(entries).filter((name) => /\.png$/i.test(name)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    names.forEach((name, index) => { images[`slide-${index + 1}.png`] = entries[name]; });
  }
  if (Object.keys(images).length === 0) throw Object.assign(new Error("Konversi PPTX memerlukan PowerPoint atau OnlyOffice yang tersedia."), { status: 503 });
  return Buffer.from(zipSync(images, { level: 0 }));
}
