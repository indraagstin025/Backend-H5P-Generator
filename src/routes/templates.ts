import { Router } from "express";
import multer from "multer";
import path from "node:path";
import { promises as fs } from "node:fs";
import { unzipSync } from "fflate";
import { prisma } from "../db.js";
import { authenticateToken, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../middleware/errorHandler.js";
import { config } from "../config.js";
import { convertToPngZip, isOnlyOfficeConfigured } from "../converter/onlyoffice.js";
import { tmpRoot } from "../services/storage.js";
import { renderTemplatePptx } from "../services/templateConversion.js";

export const templatesRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

templatesRouter.get("/", authenticateToken, asyncHandler(async (_req, res) => {
  const data = await prisma.template.findMany({ where: { approved: true }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, fileName: true, author: true, createdAt: true, coverType: true, approved: true } });
  res.json({ data });
}));

templatesRouter.get("/mine", authenticateToken, asyncHandler(async (req, res) => {
  const data = await prisma.template.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, fileName: true, author: true, createdAt: true, coverType: true, approved: true } });
  res.json({ data });
}));

templatesRouter.get("/admin", authenticateToken, requireRole("ADMIN"), asyncHandler(async (_req, res) => {
  const data = await prisma.template.findMany({ orderBy: { createdAt: "desc" }, select: { id: true, title: true, fileName: true, author: true, createdAt: true, coverType: true, approved: true } });
  res.json({ data });
}));

templatesRouter.patch("/admin/:id/approve", authenticateToken, requireRole("ADMIN"), asyncHandler(async (req, res) => {
  const result = await prisma.template.updateMany({ where: { id: String(req.params.id) }, data: { approved: true } });
  if (!result.count) { res.sendStatus(404); return; }
  res.json({ message: "Template disetujui." });
}));

templatesRouter.delete("/admin/:id", authenticateToken, requireRole("ADMIN"), asyncHandler(async (req, res) => {
  const result = await prisma.template.deleteMany({ where: { id: String(req.params.id) } });
  if (!result.count) { res.sendStatus(404); return; }
  res.sendStatus(204);
}));

templatesRouter.delete("/mine/:id", authenticateToken, asyncHandler(async (req, res) => {
  const result = await prisma.template.deleteMany({ where: { id: String(req.params.id), userId: req.user!.id } });
  if (!result.count) { res.sendStatus(404); return; }
  res.sendStatus(204);
}));

templatesRouter.post("/convert-pptx", authenticateToken, upload.single("file"), asyncHandler(async (req, res) => {
  if (!req.file || path.extname(req.file.originalname).toLowerCase() !== ".pptx") throw Object.assign(new Error("Pilih file .pptx."), { status: 400 });
  const result = await renderTemplatePptx(req.file);
  res.type("application/zip").send(result);
}));

templatesRouter.post("/", authenticateToken, upload.single("file"), asyncHandler(async (req, res) => {
  const file = req.file;
  const ext = file ? path.extname(file.originalname).toLowerCase() : "";
  if (!file || ext !== ".h5p") throw Object.assign(new Error("Template harus berupa file .h5p."), { status: 400 });
  let entries: Record<string, Uint8Array>;
  try { entries = unzipSync(file.buffer); } catch { throw Object.assign(new Error("Arsip tidak dapat dibaca."), { status: 400 }); }
  if (ext === ".h5p" ? !entries["h5p.json"] || !entries["content/content.json"] : !entries["[Content_Types].xml"] || !entries["ppt/presentation.xml"]) {
    throw Object.assign(new Error("Struktur file template tidak valid."), { status: 400 });
  }
  const coverName = Object.keys(entries).find((name) => /^docProps\/thumbnail\.(png|jpe?g)$/i.test(name));
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { name: true } });
  const title = (typeof req.body.title === "string" ? req.body.title.trim() : "").slice(0, 200) || path.basename(file.originalname, ext);
  const data = await prisma.template.create({ data: { title, fileName: path.basename(file.originalname), fileData: Uint8Array.from(file.buffer), coverData: coverName ? Uint8Array.from(entries[coverName]) : null, coverType: coverName ? (/\.png$/i.test(coverName) ? "image/png" : "image/jpeg") : null, userId: req.user!.id, author: user.name }, select: { id: true } });
  res.status(201).json({ data });
}));

templatesRouter.get("/:id/file", authenticateToken, asyncHandler(async (req, res) => {
  const item = await prisma.template.findFirst({ where: { id: String(req.params.id), ...(req.user!.role === "ADMIN" ? {} : { OR: [{ approved: true }, { userId: req.user!.id }] }) }, select: { fileData: true } });
  if (!item) { res.sendStatus(404); return; }
  res.type("application/octet-stream").send(Buffer.from(item.fileData));
}));

templatesRouter.get("/:id/cover", authenticateToken, asyncHandler(async (req, res) => {
  const item = await prisma.template.findFirst({ where: { id: String(req.params.id), ...(req.user!.role === "ADMIN" ? {} : { OR: [{ approved: true }, { userId: req.user!.id }] }) }, select: { coverData: true, coverType: true, fileName: true, fileData: true } });
  if (item && item.fileName.toLowerCase().endsWith(".pptx") && isOnlyOfficeConfigured()) {
    const dir = await fs.mkdtemp(path.join(tmpRoot(), "template-preview-"));
    const source = path.join(dir, "source.pptx");
    await fs.writeFile(source, item.fileData);
    const zip = await convertToPngZip(source, item.fileName, "pptx");
    const entries = unzipSync(zip);
    const first = Object.keys(entries).filter((name) => /\.png$/i.test(name)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
    if (first) { res.type("image/png").send(Buffer.from(entries[first])); return; }
  }
  if (!item?.coverData || !item.coverType) { res.sendStatus(404); return; }
  res.type(item.coverType).send(Buffer.from(item.coverData));
}));
