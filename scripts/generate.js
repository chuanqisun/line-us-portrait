/**
 * image-to-lineus.mjs
 *
 * PURPOSE
 * -------
 * Converts a raster image to Potrace SVG outlines, samples the SVG paths,
 * proportionally fits them into a conservative Line-us drawing rectangle,
 * generates strictly validated GCode, and optionally sends it to Line-us.
 *
 * INSTALL
 * -------
 *   npm init -y
 *   npm pkg set type=module
 *   npm install sharp potrace svg-path-properties
 *
 * RUN
 * ---
 * Generate SVG and GCode:
 *
 *   node image-to-lineus.mjs input.jpg output.svg output.gcode
 *
 * Generate and send:
 *
 *   node image-to-lineus.mjs input.jpg output.svg output.gcode --send
 *
 * Send an existing GCode file after validating and normalizing it:
 *
 *   node image-to-lineus.mjs --send-gcode drawing.gcode
 *
 * LINE-US COORDINATE AND DRAWING SPECIFICATION
 * --------------------------------------------
 * - Home position: X1000 Y1000 Z1000.
 * - Z0 is the normal pen-down position.
 * - Z1000 is the normal pen-up position.
 * - Z values below 500 are considered drawing/pen-down positions by G94.
 * - Approximately 100 drawing units equal 5 mm.
 * - Approximately 20 drawing units equal 1 mm.
 * - The advertised drawing envelope is approximately 60 × 90 mm.
 * - The reachable region is not rectangular.
 * - This program uses the conservative central rectangle:
 *
 *       X = 800..1700
 *       Y = -900..900
 *
 * - A configurable 40-unit (~2 mm) inset produces the default usable area:
 *
 *       X = 840..1660
 *       Y = -860..860
 *
 * - The old-firmware hazardous region around X < 700 is never used.
 * - The source drawing is resized using one uniform scale:
 *
 *       scale = min(usableWidth/sourceWidth, usableHeight/sourceHeight)
 *
 * - X and Y therefore always use the same scale and proportions are preserved.
 * - The fitted drawing is centered in the usable rectangle.
 * - Every rounded coordinate is checked before being written or transmitted.
 * - Coordinates are never clamped because independent clamping causes distortion.
 * - Since the safe area is rectangular and convex, a straight segment whose
 *   endpoints are inside the rectangle remains inside the rectangle.
 *
 * IMPORTANT GCODE SERIALIZATION RULES
 * -----------------------------------
 * - Generated files contain one command per line.
 * - Commands contain no JavaScript quotes, commas, arrays, or JSON syntax.
 * - Numeric parameters are finite integers.
 * - Generated drawing movements always include X, Y, and Z.
 * - Although G01 permits a single coordinate, using complete XYZ commands
 *   avoids compatibility problems with older firmware.
 * - G94 is disabled by default. The firmware defaults are used unless
 *   explicitly enabled, avoiding "Invalid Parameters" on older firmware.
 * - G28 is not required; this program returns home using the fully explicit:
 *
 *       G01 X1000 Y1000 Z1000
 *
 * - TCP commands are NUL terminated. A command is sent as:
 *
 *       COMMAND + "\0"
 *
 * - Exactly one command is sent at a time. The program waits for the
 *   NUL-terminated response before sending the next command.
 *
 * SUPPORTED LINE-US COMMAND REFERENCE
 * -----------------------------------
 *
 * G00 — Rapid Positioning
 *   Params: X Y Z
 *   Example: G00 X1200 Y1300 Z0
 *   Moves servos at full speed and may not produce a straight path. The arm
 *   can hit the body in some circumstances. G01 is preferred.
 *
 * G01 — Linear Interpolation
 *   Params: X Y Z
 *   Examples:
 *     G01 X1200 Y1300 Z1000
 *     G01 Z1000
 *   Moves in a straight line at the configured drawing speed. Parameters may
 *   be omitted to leave their respective coordinates unchanged. This program
 *   nevertheless generates complete XYZ commands for firmware compatibility.
 *
 * G28 — Home
 *   Params: none
 *   Example: G28
 *   Returns to X1000 Y1000 Z1000. This program uses an explicit G01 instead.
 *
 * G31 — Z Mapping
 *   Params: S
 *   Examples:
 *     G31 S100;200;150;0
 *     G31 Sclear
 *   Sets TopLeft;TopRight;BottomRight;BottomLeft vertical calibration values.
 *   New machines commonly start with 0;100;300;200. Calibration is normally
 *   performed using the official app.
 *
 * G40 — Uncompensated Drawing
 *   Params: X Y Z K
 *   Examples:
 *     G40 X1000 Y1500 Z0
 *     G40 X1000 Y1500 Z0 Kxy
 *     G40 X1000 Y1500 Z0 Kz
 *   Ignores scale/origin and calibration. K can exclude only XY or Z.
 *
 * G54 — Set Scale and Origin
 *   Params: X Y S
 *   Example: G54 X100 Y0 S2.5
 *   Scale is applied first and offset second. Settings are per connection;
 *   new connections default to X0 Y0 S1. This program does not use G54.
 *
 * G94 — Drawing Speed
 *   Params: S P
 *   Examples:
 *     G94 S3
 *     G94 P6
 *   S is the maximum interpolation step for Z < 500, range 1..30, default 5.
 *   P controls pen-up movement and defaults to 15. This is disabled by default
 *   in this program to maximize firmware compatibility.
 *
 * M20 — List memory files
 *   Params: none
 *   Example: M20
 *   Lists internal drawing files and their sizes.
 *
 * M23 — Memory Drawing and Subscriptions
 *   Params: S K
 *   Examples:
 *     M23 S1
 *     M23 S2 Kdefault
 *   Controls button drawing, internal-memory drawing, and subscriptions.
 *
 * M28 — Start drawing save
 *   Params: S
 *   Example: M28 S1
 *   Opens memory file 1..32 and stores subsequent commands until M29.
 *
 * M29 — End drawing save
 *   Params: none
 *   Example: M29
 *   Closes the memory file opened by M28.
 *
 * M30 — Delete memory file
 *   Params: S
 *   Example: M30 S2
 *
 * M39 — Report drawing-memory usage
 *   Params: none
 *   Example: M39
 *
 * M85 — Timed drawing
 *   Params: S P K
 *   Example: M85 S3 P120
 *   Primarily intended for demonstrations.
 *
 * M114 — Get Position
 *   Params: none
 *   Example: M114
 *   Example response: X:1200 Y:900 Z:0
 *
 * M115 — Get Capabilities
 *   Params: none
 *   Example: M115
 *   Reports CONNECTMODE and MACHINENAME.
 *
 * M122 — Diagnostics
 *   Params: none
 *   Example: M122
 *
 * M170 — Reserved
 *   Not available through the WebSocket API.
 *
 * M171 — Factory Reset
 *   Params: S
 *   Examples:
 *     M171 SCONFIRM
 *     M171 SSPIFFS
 *   Destructive and not available through the WebSocket API.
 *
 * M172 — Reserved
 *
 * M280 — Servo Reversal
 *   Reverses servo direction and should not be used by this application.
 *
 * M291 — Disable/enable Gestures
 *   Params: S
 *   Examples:
 *     M291 S2
 *     M291 S1
 *
 * M374 — Save/clear Calibration
 *   Params: optional S
 *   Examples:
 *     M374
 *     M374 Sclear
 *
 * M550 — Set/Get Machine Name
 *   Params: optional P
 *   Examples:
 *     M550 Probs-lineus
 *     M550
 *
 * M552 — Startup Mode
 *   Params: S P
 *   Examples:
 *     M552 S2
 *     M552 P2
 *   Controls startup Wi-Fi mode and Red-mode access-point naming.
 *
 * M587 — Store/List Wi-Fi Network
 *   Params: S P
 *   Examples:
 *     M587
 *     M587 Smy-ssid Pmypassword
 *     M587 Smy-ssid
 *   Not available through the WebSocket API.
 *
 * M588 — Forget Wi-Fi Network
 *   Params: S
 *   Examples:
 *     M588 Smy-ssid
 *     M588 S*
 *   Not available through the WebSocket API.
 *
 * M997 — Firmware Update
 *   Example: M997
 *   Downloads firmware and restarts. Only use when an update is released.
 *
 * SAFETY
 * ------
 * - Update firmware and perform calibration with the official app.
 * - Test first without a pen installed.
 * - Ensure the magnetic plate and paper cannot move.
 * - Never transmit unvalidated third-party GCode.
 * - This application's coordinate rectangle is conservative, but mechanical
 *   calibration and individual machine condition remain the user's responsibility.
 */

import fs from "node:fs/promises";
import net from "node:net";
import potracePackage from "potrace";
import sharp from "sharp";
import { svgPathProperties } from "svg-path-properties";

const { trace } = potracePackage;

const LINE_US = Object.freeze({
  unitsPerApproximateMm: 20,

  home: Object.freeze({
    x: 1000,
    y: 1000,
    z: 1000,
  }),

  pen: Object.freeze({
    down: 0,
    up: 1000,
    drawingThreshold: 500,
  }),

  safeDrawingArea: Object.freeze({
    minX: 800,
    maxX: 1700,
    minY: -900,
    maxY: 900,
  }),

  tcp: Object.freeze({
    host: process.env.LINE_US_HOST ?? "line-us.local",
    port: Number(process.env.LINE_US_PORT ?? 1337),
    connectTimeoutMs: 10_000,
    responseTimeoutMs: 30_000,
  }),

  speed: Object.freeze({
    drawingDefault: 5,
    travelDefault: 15,
    minimum: 1,
    maximum: 30,
  }),
});

const CONFIG = Object.freeze({
  raster: Object.freeze({
    width: 800,
    height: 800,
    threshold: 145,
    blurSigma: 0.7,
  }),

  tracing: Object.freeze({
    sampleSpacing: 2.5,
    minimumPathLength: 6,
    turdSize: 4,
    optTolerance: 0.25,
  }),

  machine: Object.freeze({
    marginUnits: 40,
    penDown: LINE_US.pen.down,
    penUp: LINE_US.pen.up,

    // Keep false unless the connected firmware is known to accept G94.
    emitDrawingSpeedCommands: false,
    drawingSpeed: LINE_US.speed.drawingDefault,
    travelSpeed: LINE_US.speed.travelDefault,

    returnHome: true,
  }),
});

await main();

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === "--send-gcode") {
    const filename = args[1];

    if (!filename) {
      throw new Error("Usage: node image-to-lineus.mjs --send-gcode drawing.gcode");
    }

    const text = await fs.readFile(filename, "utf8");
    const commands = normalizeAndValidateGcode(text);

    console.log(`Validated ${commands.length} commands from ${filename}.`);
    await sendToLineUs(commands, LINE_US.tcp);
    return;
  }

  const [input = "input.jpg", svgOutput = "output.svg", gcodeOutput = "output.gcode", option] = args;

  validateConfiguration(CONFIG);

  const usableArea = insetRectangle(LINE_US.safeDrawingArea, CONFIG.machine.marginUnits);

  const bitmap = await preprocessImage(input, CONFIG.raster);
  const svg = await traceBitmap(bitmap, CONFIG);

  await fs.writeFile(svgOutput, svg, "utf8");

  const sourcePaths = extractSvgPaths(svg)
    .flatMap(splitSubpaths)
    .map((pathData) => sampleSvgPath(pathData, CONFIG.tracing.sampleSpacing))
    .filter((points) => points.length >= 2 && polylineLength(points) >= CONFIG.tracing.minimumPathLength);

  if (sourcePaths.length === 0) {
    throw new Error("No drawable paths found. Adjust threshold or preprocessing settings.");
  }

  const fit = fitPathsProportionally(sourcePaths, usableArea);
  const orderedPaths = orderPathsByNearestEndpoint(fit.paths, LINE_US.home);

  validateAllPathsInsideRectangle(orderedPaths, usableArea);

  const generatedCommands = pathsToGcode(orderedPaths, CONFIG.machine);

  // Validate the final serialized commands, not only the source points.
  const commands = normalizeAndValidateGcode(generatedCommands.join("\n"));

  await fs.writeFile(gcodeOutput, `${commands.join("\n")}\n`, "utf8");

  printSummary({
    svgOutput,
    gcodeOutput,
    commands,
    paths: orderedPaths,
    usableArea,
    fit,
  });

  if (option === "--send") {
    await sendToLineUs(commands, LINE_US.tcp);
  }
}

function validateConfiguration(config) {
  const { marginUnits, penDown, penUp } = config.machine;
  const area = LINE_US.safeDrawingArea;

  assertFiniteInteger(marginUnits, "marginUnits");

  if (marginUnits < 0) {
    throw new RangeError("marginUnits cannot be negative.");
  }

  if (marginUnits * 2 >= area.maxX - area.minX || marginUnits * 2 >= area.maxY - area.minY) {
    throw new RangeError("The margin consumes the safe drawing area.");
  }

  assertFiniteInteger(penDown, "penDown");
  assertFiniteInteger(penUp, "penUp");

  if (penDown < 0 || penDown >= LINE_US.pen.drawingThreshold) {
    throw new RangeError("penDown must be in the range 0..499.");
  }

  if (penUp < LINE_US.pen.drawingThreshold || penUp > 1000) {
    throw new RangeError("penUp must be in the range 500..1000.");
  }

  for (const [name, speed] of [
    ["drawingSpeed", config.machine.drawingSpeed],
    ["travelSpeed", config.machine.travelSpeed],
  ]) {
    assertFiniteInteger(speed, name);

    if (speed < LINE_US.speed.minimum || speed > LINE_US.speed.maximum) {
      throw new RangeError(`${name} must be in the range 1..30.`);
    }
  }
}

async function preprocessImage(filename, options) {
  return sharp(filename)
    .flatten({ background: "#ffffff" })
    .resize(options.width, options.height, {
      fit: "inside",
      withoutEnlargement: true,
      background: "#ffffff",
    })
    .grayscale()
    .normalize()
    .blur(options.blurSigma)
    .threshold(options.threshold)
    .png()
    .toBuffer();
}

function traceBitmap(bitmap, config) {
  return new Promise((resolve, reject) => {
    trace(
      bitmap,
      {
        threshold: config.raster.threshold,
        turdSize: config.tracing.turdSize,
        optCurve: true,
        optTolerance: config.tracing.optTolerance,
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
  return pathData.match(/[Mm][^Mm]*/g) ?? [pathData];
}

function sampleSvgPath(pathData, spacing) {
  const properties = new svgPathProperties(pathData);
  const totalLength = properties.getTotalLength();

  if (!Number.isFinite(totalLength) || totalLength <= 0) return [];

  const segmentCount = Math.max(1, Math.ceil(totalLength / spacing));
  const points = [];

  for (let index = 0; index <= segmentCount; index++) {
    const distance = (index / segmentCount) * totalLength;
    const sampled = properties.getPointAtLength(distance);
    const point = { x: sampled.x, y: sampled.y };

    if (Number.isFinite(point.x) && Number.isFinite(point.y) && !samePoint(points.at(-1), point)) {
      points.push(point);
    }
  }

  return points;
}

function fitPathsProportionally(paths, target) {
  const source = getBounds(paths);
  const sourceWidth = source.maxX - source.minX;
  const sourceHeight = source.maxY - source.minY;
  const targetWidth = target.maxX - target.minX;
  const targetHeight = target.maxY - target.minY;

  if (sourceWidth <= 0 && sourceHeight <= 0) {
    throw new Error("The source drawing has no measurable size.");
  }

  const scaleX = sourceWidth > 0 ? targetWidth / sourceWidth : Infinity;

  const scaleY = sourceHeight > 0 ? targetHeight / sourceHeight : Infinity;

  // One scale for both dimensions guarantees preserved proportions.
  const scale = Math.min(scaleX, scaleY);

  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error("Unable to calculate a valid drawing scale.");
  }

  const fittedWidth = sourceWidth * scale;
  const fittedHeight = sourceHeight * scale;
  const left = target.minX + (targetWidth - fittedWidth) / 2;
  const bottom = target.minY + (targetHeight - fittedHeight) / 2;

  const fittedPaths = paths.map((path) =>
    path.map(({ x, y }) => ({
      x: Math.round(left + (x - source.minX) * scale),

      // SVG Y points downward, so invert it for machine coordinates.
      y: Math.round(bottom + fittedHeight - (y - source.minY) * scale),
    })),
  );

  validateAllPathsInsideRectangle(fittedPaths, target);

  return {
    paths: fittedPaths,
    scale,
    sourceBounds: source,
    fittedBounds: getBounds(fittedPaths),
  };
}

function pathsToGcode(paths, options) {
  const commands = [];
  let position = { ...LINE_US.home };

  if (options.emitDrawingSpeedCommands) {
    commands.push(`G94 S${options.drawingSpeed}`);
    commands.push(`G94 P${options.travelSpeed}`);
  }

  // Use complete XYZ commands even for pen-only operations.
  position = { ...position, z: options.penUp };
  commands.push(formatG01(position, { allowHome: true }));

  for (const path of paths) {
    if (path.length < 2) continue;

    const first = path[0];

    position = {
      x: first.x,
      y: first.y,
      z: options.penUp,
    };
    commands.push(formatG01(position));

    position = {
      ...position,
      z: options.penDown,
    };
    commands.push(formatG01(position));

    for (const point of path.slice(1)) {
      position = {
        x: point.x,
        y: point.y,
        z: options.penDown,
      };
      commands.push(formatG01(position));
    }

    position = {
      ...position,
      z: options.penUp,
    };
    commands.push(formatG01(position));
  }

  if (options.returnHome) {
    commands.push(formatG01(LINE_US.home, { allowHome: true }));
  }

  return commands;
}

function formatG01(point, { allowHome = false } = {}) {
  validateMachinePoint(point, { allowHome });

  return `G01 X${point.x} Y${point.y} Z${point.z}`;
}

/**
 * Accepts generated or external GCode, removes common formatting mistakes,
 * validates supported drawing commands, and returns canonical commands.
 */
function normalizeAndValidateGcode(text) {
  const commands = [];
  const lines = text
    .replace(/^\uFEFF/, "")
    .replaceAll("\r", "\n")
    .split("\n");

  let position = { ...LINE_US.home };

  for (let lineNumber = 1; lineNumber <= lines.length; lineNumber++) {
    let line = lines[lineNumber - 1].trim();

    if (!line) continue;

    // Remove ordinary GCode comments.
    line = line.replace(/\([^)]*\)/g, "");
    line = line.replace(/;.*$/, "");
    line = line.trim();

    if (!line) continue;

    // Diagnose accidental JavaScript/JSON array formatting explicitly.
    if (/^["'[\],]|["'\],]$/.test(line)) {
      throw new SyntaxError(`Line ${lineNumber} contains JSON/JavaScript punctuation: ${line}`);
    }

    const commandMatch = line.match(/^([GMT]\d+)\b(.*)$/i);

    if (!commandMatch) {
      throw new SyntaxError(`Line ${lineNumber} is not valid GCode: ${line}`);
    }

    const code = commandMatch[1].toUpperCase();
    const parameterText = commandMatch[2].trim();

    if (code === "G01") {
      const params = parseNumericParameters(parameterText, new Set(["X", "Y", "Z"]), lineNumber);

      if (Object.keys(params).length === 0) {
        throw new SyntaxError(`Line ${lineNumber}: G01 has no parameters.`);
      }

      position = {
        x: params.X ?? position.x,
        y: params.Y ?? position.y,
        z: params.Z ?? position.z,
      };

      const isHome = position.x === LINE_US.home.x && position.y === LINE_US.home.y && position.z === LINE_US.home.z;

      validateMachinePoint(position, { allowHome: isHome });

      // Canonicalize partial G01 commands into complete XYZ commands.
      commands.push(formatG01(position, { allowHome: isHome }));
      continue;
    }

    if (code === "G28") {
      if (parameterText) {
        throw new SyntaxError(`Line ${lineNumber}: G28 does not accept parameters.`);
      }

      position = { ...LINE_US.home };
      commands.push(formatG01(position, { allowHome: true }));
      continue;
    }

    if (code === "G94") {
      const params = parseNumericParameters(parameterText, new Set(["S", "P"]), lineNumber);

      if (Object.keys(params).length !== 1) {
        throw new SyntaxError(`Line ${lineNumber}: use exactly one G94 parameter per command.`);
      }

      const [name, value] = Object.entries(params)[0];

      if (!Number.isInteger(value) || value < LINE_US.speed.minimum || value > LINE_US.speed.maximum) {
        throw new RangeError(`Line ${lineNumber}: G94 ${name} must be an integer from 1 to 30.`);
      }

      commands.push(`G94 ${name}${value}`);
      continue;
    }

    throw new SyntaxError(`Line ${lineNumber}: ${code} is not allowed by the safe sender.`);
  }

  if (commands.length === 0) {
    throw new Error("The GCode input contains no executable commands.");
  }

  return commands;
}

function parseNumericParameters(text, allowedNames, lineNumber) {
  const parameters = {};
  let cursor = 0;

  const pattern = /([A-Za-z])\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))/g;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    const skipped = text.slice(cursor, match.index).trim();

    if (skipped) {
      throw new SyntaxError(`Line ${lineNumber}: invalid parameter text "${skipped}".`);
    }

    const name = match[1].toUpperCase();
    const value = Number(match[2]);

    if (!allowedNames.has(name)) {
      throw new SyntaxError(`Line ${lineNumber}: parameter ${name} is not allowed.`);
    }

    if (Object.hasOwn(parameters, name)) {
      throw new SyntaxError(`Line ${lineNumber}: duplicate ${name} parameter.`);
    }

    if (!Number.isFinite(value)) {
      throw new SyntaxError(`Line ${lineNumber}: ${name} is not finite.`);
    }

    parameters[name] = value;
    cursor = pattern.lastIndex;
  }

  const remainder = text.slice(cursor).trim();

  if (remainder) {
    throw new SyntaxError(`Line ${lineNumber}: invalid parameter text "${remainder}".`);
  }

  return parameters;
}

async function sendToLineUs(commands, connection) {
  const socket = net.createConnection({
    host: connection.host,
    port: connection.port,
  });

  socket.setEncoding("utf8");
  socket.setNoDelay(true);

  let buffer = "";
  const responses = [];
  const waiters = [];

  socket.on("data", (chunk) => {
    buffer += chunk;

    while (buffer.includes("\0")) {
      const delimiter = buffer.indexOf("\0");
      const response = buffer.slice(0, delimiter).replace(/\r?\n/g, "").trim();
      buffer = buffer.slice(delimiter + 1);

      const waiter = waiters.shift();

      if (waiter) waiter.resolve(response);
      else responses.push(response);
    }
  });

  await waitForConnection(socket, connection.connectTimeoutMs);

  try {
    const greeting = await nextResponse(connection.responseTimeoutMs);

    if (!/^hello\b/i.test(greeting)) {
      throw new Error(`Unexpected Line-us greeting: ${greeting}`);
    }

    console.log(`Received: ${greeting}`);

    for (let index = 0; index < commands.length; index++) {
      const command = commands[index];

      // The API protocol uses a NUL command terminator.
      socket.write(`${command}\0`);

      const response = await nextResponse(connection.responseTimeoutMs);
      console.log(`Sent: ${command}`);
      console.log(`Received: ${response}`);

      if (/^error\b/i.test(response)) {
        throw new Error(`Line-us rejected command ${index + 1}/${commands.length}: ` + `${command}\nResponse: ${response}`);
      }

      if (!/^ok\b/i.test(response)) {
        throw new Error(`Unexpected response to "${command}": ${response}`);
      }
    }
  } finally {
    socket.end();
  }

  function nextResponse(timeoutMs) {
    if (responses.length > 0) {
      return Promise.resolve(responses.shift());
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject,
      };

      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);

        reject(new Error(`Timed out waiting ${timeoutMs} ms for Line-us.`));
      }, timeoutMs);

      waiters.push(waiter);
    });
  }
}

function waitForConnection(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Line-us connection timed out after ${timeoutMs} ms.`));
    }, timeoutMs);

    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });

    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function validateMachinePoint(point, { allowHome = false } = {}) {
  for (const coordinate of ["x", "y", "z"]) {
    assertFiniteInteger(point[coordinate], coordinate.toUpperCase());
  }

  const isHome = point.x === LINE_US.home.x && point.y === LINE_US.home.y && point.z === LINE_US.home.z;

  if (allowHome && isHome) return;

  const area = LINE_US.safeDrawingArea;

  if (point.x < area.minX || point.x > area.maxX || point.y < area.minY || point.y > area.maxY) {
    throw new RangeError(`Unsafe coordinate X${point.x} Y${point.y}; allowed drawing range is ` + `X${area.minX}..${area.maxX}, Y${area.minY}..${area.maxY}.`);
  }

  if (point.z < 0 || point.z > 1000) {
    throw new RangeError(`Unsafe Z${point.z}; allowed range is 0..1000.`);
  }
}

function validateAllPathsInsideRectangle(paths, rectangle) {
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    for (let pointIndex = 0; pointIndex < paths[pathIndex].length; pointIndex++) {
      const point = paths[pathIndex][pointIndex];

      if (!pointInsideRectangle(point, rectangle)) {
        throw new RangeError(`Path ${pathIndex}, point ${pointIndex} is outside the usable area: ` + `X${point.x} Y${point.y}.`);
      }
    }
  }
}

function insetRectangle(rectangle, margin) {
  return Object.freeze({
    minX: rectangle.minX + margin,
    maxX: rectangle.maxX - margin,
    minY: rectangle.minY + margin,
    maxY: rectangle.maxY - margin,
  });
}

function pointInsideRectangle(point, rectangle) {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= rectangle.minX &&
    point.x <= rectangle.maxX &&
    point.y >= rectangle.minY &&
    point.y <= rectangle.maxY
  );
}

function getBounds(paths) {
  const points = paths.flat();

  if (points.length === 0) {
    throw new Error("Cannot calculate bounds for an empty drawing.");
  }

  return {
    minX: Math.min(...points.map(({ x }) => x)),
    maxX: Math.max(...points.map(({ x }) => x)),
    minY: Math.min(...points.map(({ y }) => y)),
    maxY: Math.max(...points.map(({ y }) => y)),
  };
}

function orderPathsByNearestEndpoint(paths, initialPosition) {
  const remaining = paths.map((path) => [...path]);
  const ordered = [];
  let cursor = initialPosition;

  while (remaining.length > 0) {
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

function printSummary({ svgOutput, gcodeOutput, commands, paths, usableArea, fit }) {
  const width = fit.fittedBounds.maxX - fit.fittedBounds.minX;

  const height = fit.fittedBounds.maxY - fit.fittedBounds.minY;

  console.log({
    svgOutput,
    gcodeOutput,
    paths: paths.length,
    commands: commands.length,
    uniformScale: fit.scale,
    proportionsPreserved: true,
    fittedBounds: fit.fittedBounds,
    usableArea,
    approximateSizeMm: {
      width: width / LINE_US.unitsPerApproximateMm,
      height: height / LINE_US.unitsPerApproximateMm,
    },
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
  return Boolean(a && a.x === b.x && a.y === b.y);
}

function assertFiniteInteger(value, name) {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new TypeError(`${name} must be a finite integer; received ${value}.`);
  }
}
