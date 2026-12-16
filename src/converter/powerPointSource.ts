import { promises as fs } from "node:fs";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import sharp from "sharp";

const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";

export async function preparePowerPointSource(source: string, directory: string): Promise<string> {
  const entries = unzipSync(await fs.readFile(source));
  const parser = new DOMParser();
  const serializer = new XMLSerializer();
  const converted = new Map<string, Uint8Array>();
  const textLayouts: Array<{ slide: number; shape: number; lines: number }> = [];
  for (const name of Object.keys(entries)) {
    if (!/^ppt\/(slides|slideMasters|slideLayouts)\/[^/]+\.xml$/.test(name)) continue;
    const document = parser.parseFromString(strFromU8(entries[name]), "application/xml");
    const relName = path.posix.join(path.posix.dirname(name), "_rels", path.posix.basename(name) + ".rels");
    const relationships = new Map<string, string>();
    if (entries[relName]) {
      const rels = parser.parseFromString(strFromU8(entries[relName]), "application/xml");
      for (const rel of Array.from(rels.getElementsByTagName("Relationship"))) {
        if (rel.getAttribute("TargetMode") === "External") continue;
        relationships.set(rel.getAttribute("Id")!, path.posix.normalize(path.posix.join(path.posix.dirname(name), rel.getAttribute("Target")!)));
      }
    }
    let changed = false;
    for (const svg of Array.from(document.getElementsByTagNameNS(SVG, "svgBlip"))) {
      const blip = svg.parentNode?.parentNode?.parentNode;
      if (!blip || blip.nodeType !== 1) continue;
      const raster = relationships.get((blip as Element).getAttributeNS(RELATIONSHIP, "embed")!);
      const vector = relationships.get(svg.getAttributeNS(RELATIONSHIP, "embed")!);
      if (!raster || !vector || !entries[raster] || !entries[vector] || !/\.png$/i.test(raster)) continue;
      // Rasterize the SVG with the same engine used for image processing, before Office export.
      let bytes = converted.get(vector);
      if (!bytes) {
        bytes = await sharp(Buffer.from(entries[vector])).resize({ width: 1920 }).png().toBuffer();
        converted.set(vector, bytes);
      }
      entries[raster] = Uint8Array.from(bytes);
      svg.parentNode?.parentNode?.removeChild(svg.parentNode);
      changed = true;
    }
    for (const body of Array.from(document.getElementsByTagNameNS(DRAWING, "bodyPr"))) {
      if (body.hasAttribute("wrap") || !body.getElementsByTagNameNS(DRAWING, "spAutoFit").length) continue;
      const shape = body.parentNode?.parentNode;
      if (!shape || shape.nodeType !== 1) continue;
      const element = shape as Element;
      const extent = element.getElementsByTagNameNS(DRAWING, "ext")[0];
      const spacing = element.getElementsByTagNameNS(DRAWING, "spcPts")[0];
      const paragraphs = element.getElementsByTagNameNS(DRAWING, "p");
      if (!extent || !spacing || paragraphs.length !== 1 || element.getElementsByTagNameNS(DRAWING, "br").length) continue;
      const height = Number(extent.getAttribute("cy")) / 12700;
      const lineHeight = Number(spacing.getAttribute("val")) / 100;
      if (height > 0 && lineHeight > 0 && height < lineHeight * 1.5) {
        body.setAttribute("wrap", "none");
        changed = true;
      } else if (height > 0 && lineHeight > 0) {
        const lines = Math.round(height / lineHeight);
        const slide = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
        const identity = element.getElementsByTagNameNS("http://schemas.openxmlformats.org/presentationml/2006/main", "cNvPr")[0];
        if (slide && identity && lines > 1 && Math.abs(height / lineHeight - lines) < 0.05) {
          textLayouts.push({ slide: Number(slide[1]), shape: Number(identity.getAttribute("id")), lines });
        }
      }
    }
    if (changed) entries[name] = strToU8(serializer.serializeToString(document));
  }
  const prepared = path.join(directory, "render-source.pptx");
  await fs.writeFile(prepared, zipSync(entries));
  await fs.writeFile(path.join(directory, "text-layout.json"), JSON.stringify(textLayouts));
  return prepared;
}
