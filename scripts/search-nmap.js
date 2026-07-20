// find-line-us.mjs
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { createInterface } from "node:readline";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", reject);

    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited with ${code}: ${stderr.trim()}`));
    });
  });
}

async function isWireless(interfaceName) {
  try {
    await access(`/sys/class/net/${interfaceName}/wireless`);
    return true;
  } catch {
    return false;
  }
}

async function getWirelessNetworks() {
  const output = await run("ip", ["-j", "addr", "show"]);
  const interfaces = JSON.parse(output);
  const networks = [];

  for (const networkInterface of interfaces) {
    if (!(await isWireless(networkInterface.ifname))) continue;

    for (const address of networkInterface.addr_info ?? []) {
      if (address.family === "inet" && address.scope === "global" && address.local && address.prefixlen) {
        networks.push({
          interface: networkInterface.ifname,
          cidr: `${address.local}/${address.prefixlen}`,
        });
      }
    }
  }

  return networks;
}

function scanNetwork(cidr, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "nmap",
      [
        "-p",
        "1337",
        "--open", // Two dashes, not "-open"
        "-T4",
        "-Pn",
        "-oG",
        "-", // Grepable results on stdout
        cidr,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const found = new Set();
    let stderr = "";
    let timedOut = false;

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const lines = createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });

    lines.on("line", (line) => {
      if (!line.includes("1337/open/tcp")) return;

      const match = line.match(/^Host:\s+(\S+)/);
      if (match) found.add(match[1]);
    });

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");

      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 2_000).unref();
    }, timeoutMs);

    timeout.unref();

    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timeout);

      if (timedOut) {
        reject(new Error(`nmap timed out while scanning ${cidr}`));
      } else if (code !== 0) {
        reject(new Error(`nmap exited with ${code}: ${stderr.trim()}`));
      } else {
        resolve([...found]);
      }
    });
  });
}

const networks = await getWirelessNetworks();

if (networks.length === 0) {
  console.error("No active wireless IPv4 interfaces found.");
  process.exitCode = 1;
} else {
  for (const { interface: name, cidr } of networks) {
    console.log(`Scanning ${cidr} on ${name}...`);

    try {
      const addresses = await scanNetwork(cidr);

      if (addresses.length === 0) {
        console.log("No devices with TCP port 1337 open.");
      } else {
        for (const address of addresses) {
          console.log(`Line-us candidate: ${address}:1337`);
        }
      }
    } catch (error) {
      console.error(error.message);
    }
  }
}
