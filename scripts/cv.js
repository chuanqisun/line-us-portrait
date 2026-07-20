/**
 * RESEARCH SUMMARY — image → SVG → Line-us GCode
 *
 * Recommended Node.js pipeline:
 *
 * 1. sharp
 *    Resize, grayscale, normalize, blur, threshold, and optionally edge-detect.
 *    Requires Node.js >=20.9.
 *    Source: ([sharp.pixelplumbing.com](https://sharp.pixelplumbing.com/?utm_source=openai))
 *
 * 2. potrace
 *    Converts a monochrome bitmap into SVG paths.
 *    Important: Potrace creates shape OUTLINES, not centerlines. Thick source
 *    strokes may therefore become two plotted lines. It is GPL-2.0, so review
 *    licensing before distributing a closed-source application.
 *    Source: ([npmjs.com](https://www.npmjs.com/package/potrace?utm_source=openai))
 *
 * 3. svg-path-properties
 *    Samples Bézier SVG paths into straight line segments in Node.js.
 *    Source: ([npmjs.com](https://www.npmjs.com/package/svg-path-properties?utm_source=openai))
 *
 * 4. Line-us
 *    Supports TCP on line-us.local:1337 and WebSocket connections.
 *    Z=0 means pen down; Z=1000 means pen up.
 *    100 machine units are approximately 5 mm.
 *    Send one command and wait for its response before sending the next.
 *    Source: ([github.com](https://github.com/Line-us/Line-us-Programming?utm_source=openai))
 *
 * MVP approach:
 *
 *   photograph
 *     → Sharp preprocessing
 *     → monochrome PNG
 *     → Potrace outline SVG
 *     → sample curves as polylines
 *     → scale/translate into Line-us coordinates
 *     → nearest-neighbor path ordering
 *     → G01 commands
 *
 * Later-quality improvements:
 *
 * - Add several preprocessing modes:
 *   silhouette, threshold, Sobel edges, and hatching.
 * - Implement Zhang-Suen thinning in JavaScript for true centerline tracing.
 * - Simplify sampled paths using Ramer-Douglas-Peucker.
 * - Join nearby path endpoints.
 * - Remove tiny paths/noise.
 * - Add 2-opt route optimization to reduce pen-up travel.
 * - Preview the exact plotted paths before sending.
 * - Validate points against the non-rectangular Line-us drawing area.
 *
 * Install:
 *
 *   npm init -y
 *   npm pkg set type=module
 *   npm install sharp potrace svg-path-properties
 *
 * Run:
 *
 *   node image-to-lineus.mjs input.jpg output.svg output.gcode
 *
 * Optional plotting:
 *
 *   node image-to-lineus.mjs input.jpg output.svg output.gcode --send
 */

import fs from "node:fs/promises";
import net from "node:net";
import potracePackage from "potrace";
import sharp from "sharp";
import { svgPathProperties } from "svg-path-properties";

const { trace } = potracePackage;

const [, , input = "input.jpg", svgOutput = "output.svg", gcodeOutput = "output.gcode", flag] = process.argv;

const config = {
  rasterWidth: 700,
  rasterHeight: 700,
  threshold: 145,
  blurSigma: 0.7,

  // Maximum distance between sampled SVG points, in raster pixels.
  sampleSpacing: 2.5,

  // Ignore paths shorter than this many raster pixels.
  minimumPathLength: 6,

  // Approximate Line-us plotting box. A production app should use a polygonal
  // drawing-area constraint rather than assuming the area is rectangular.
  machineBounds: {
    minX: 700,
    maxX: 1700,
    minY: -800,
    maxY: 800,
  },

  penDown: 0,
  penUp: 1000,

  host: "line-us.local",
  port: 1337,
};

await main();

async function main() {
  const bitmap = await preprocessImage(input, config);
  const svg = await traceBitmap(bitmap, config.threshold);

  await fs.writeFile(svgOutput, svg);

  const paths = extractSvgPaths(svg)
    .flatMap(splitSubpaths)
    .map((pathData) => sampleSvgPath(pathData, config.sampleSpacing))
    .filter((points) => polylineLength(points) >= config.minimumPathLength);

  if (!paths.length) {
    throw new Error("No drawable paths found. Try changing threshold or preprocessing.");
  }

  const transformed = fitPathsToMachine(paths, config.machineBounds);
  const ordered = orderPathsByNearestEndpoint(transformed);
  const gcode = pathsToGcode(ordered, config);

  await fs.writeFile(gcodeOutput, `${gcode.join("\n")}\n`);

  console.log({
    svgOutput,
    gcodeOutput,
    paths: ordered.length,
    commands: gcode.length,
  });

  if (flag === "--send") {
    await sendToLineUs(gcode, config);
  }
}

async function preprocessImage(filename, options) {
  return sharp(filename)
    .flatten({ background: "white" })
    .resize(options.rasterWidth, options.rasterHeight, {
      fit: "inside",
      withoutEnlargement: true,
      background: "white",
    })
    .grayscale()
    .normalize()
    .blur(options.blurSigma)
    .threshold(options.threshold)
    .png()
    .toBuffer();
}

function traceBitmap(bitmap, threshold) {
  return new Promise((resolve, reject) => {
    trace(
      bitmap,
      {
        threshold,
        turdSize: 4,
        optCurve: true,
        optTolerance: 0.25,
        color: "black",
        background: "transparent",
      },
      (error, svg) => {
        if (error) reject(error);
        else resolve(svg);
      },
    );
  });
}

function extractSvgPaths(svg) {
  return [...svg.matchAll(/<path\b[^>]*\bd=(["'])(.*?)\1/gis)].map((match) => decodeXml(match[2]));
}

function decodeXml(value) {
  return value.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function splitSubpaths(pathData) {
  return pathData.match(/[Mm][^Mm]*/g) ?? [];
}

function sampleSvgPath(pathData, spacing) {
  const path = new svgPathProperties(pathData);
  const length = path.getTotalLength();

  if (!Number.isFinite(length) || length === 0) return [];

  const segmentCount = Math.max(1, Math.ceil(length / spacing));
  const points = [];

  for (let index = 0; index <= segmentCount; index++) {
    const point = path.getPointAtLength((index / segmentCount) * length);

    if (Number.isFinite(point.x) && Number.isFinite(point.y) && !samePoint(points.at(-1), point)) {
      points.push({ x: point.x, y: point.y });
    }
  }

  return points;
}

function fitPathsToMachine(paths, bounds) {
  const points = paths.flat();

  const source = {
    minX: Math.min(...points.map(({ x }) => x)),
    maxX: Math.max(...points.map(({ x }) => x)),
    minY: Math.min(...points.map(({ y }) => y)),
    maxY: Math.max(...points.map(({ y }) => y)),
  };

  const sourceWidth = Math.max(1, source.maxX - source.minX);
  const sourceHeight = Math.max(1, source.maxY - source.minY);
  const targetWidth = bounds.maxX - bounds.minX;
  const targetHeight = bounds.maxY - bounds.minY;
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);

  const renderedWidth = sourceWidth * scale;
  const renderedHeight = sourceHeight * scale;
  const offsetX = bounds.minX + (targetWidth - renderedWidth) / 2;
  const offsetY = bounds.minY + (targetHeight - renderedHeight) / 2;

  return paths.map((path) =>
    path.map(({ x, y }) => ({
      x: Math.round(offsetX + (x - source.minX) * scale),

      // SVG Y increases downward; machine Y is flipped here.
      y: Math.round(offsetY + renderedHeight - (y - source.minY) * scale),
    })),
  );
}

function orderPathsByNearestEndpoint(paths) {
  const remaining = paths.map((path) => [...path]);
  const ordered = [];
  let cursor = { x: 1000, y: 1000 };

  while (remaining.length) {
    let bestIndex = 0;
    let reverse = false;
    let bestDistance = Infinity;

    for (let index = 0; index < remaining.length; index++) {
      const path = remaining[index];
      const startDistance = squaredDistance(cursor, path[0]);
      const endDistance = squaredDistance(cursor, path.at(-1));

      if (startDistance < bestDistance) {
        bestDistance = startDistance;
        bestIndex = index;
        reverse = false;
      }

      if (endDistance < bestDistance) {
        bestDistance = endDistance;
        bestIndex = index;
        reverse = true;
      }
    }

    const [selected] = remaining.splice(bestIndex, 1);
    if (reverse) selected.reverse();

    ordered.push(selected);
    cursor = selected.at(-1);
  }

  return ordered;
}

function pathsToGcode(paths, options) {
  const commands = [];

  for (const path of paths) {
    if (path.length < 2) continue;

    const first = path[0];

    // Travel to the beginning with the pen raised.
    commands.push(g01(first, options.penUp));

    // Lower the pen at the same point.
    commands.push(g01(first, options.penDown));

    for (const point of path.slice(1)) {
      commands.push(g01(point, options.penDown));
    }

    // Raise the pen before travelling to another path.
    commands.push(g01(path.at(-1), options.penUp));
  }

  return commands;
}

function g01({ x, y }, z) {
  return `G01 X${Math.round(x)} Y${Math.round(y)} Z${z}`;
}

async function sendToLineUs(commands, options) {
  const socket = net.createConnection({
    host: options.host,
    port: options.port,
  });

  let buffer = "";
  const responseQueue = [];
  const waiters = [];

  socket.setEncoding("utf8");

  socket.on("data", (chunk) => {
    buffer += chunk;

    while (buffer.includes("\0")) {
      const delimiter = buffer.indexOf("\0");
      const response = buffer.slice(0, delimiter).trim();
      buffer = buffer.slice(delimiter + 1);

      const waiter = waiters.shift();
      if (waiter) waiter(response);
      else responseQueue.push(response);
    }
  });

  await onceConnected(socket);

  // Consume the initial "hello" response.
  const greeting = await nextResponse();
  console.log(greeting);

  for (let index = 0; index < commands.length; index++) {
    const command = commands[index];

    socket.write(`${command}\n`);
    const response = await nextResponse();

    if (!response.startsWith("ok")) {
      socket.destroy();
      throw new Error(`Line-us rejected "${command}": ${response}`);
    }

    if (index % 100 === 0) {
      console.log(`Sent ${index + 1}/${commands.length}`);
    }
  }

  socket.end();

  function nextResponse() {
    if (responseQueue.length) {
      return Promise.resolve(responseQueue.shift());
    }

    return new Promise((resolve) => waiters.push(resolve));
  }
}

function onceConnected(socket) {
  return new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
}

function polylineLength(points) {
  let total = 0;

  for (let index = 1; index < points.length; index++) {
    total += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
  }

  return total;
}

function squaredDistance(a, b) {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

function samePoint(a, b) {
  return a && a.x === b.x && a.y === b.y;
}
