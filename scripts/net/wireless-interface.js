import { access } from "node:fs/promises";
import os from "node:os";

const MAX_HOSTS = 4096;

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function isWireless(name) {
  return (await exists(`/sys/class/net/${name}/wireless`)) || (await exists(`/sys/class/net/${name}/phy80211`));
}

function ipToInt(ip) {
  return ip.split(".").reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

export function intToIp(value) {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

export async function wirelessNetworks() {
  const interfaces = os.networkInterfaces();
  const networks = [];

  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!(await isWireless(name))) continue;

    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal || !address.netmask) continue;

      const ip = ipToInt(address.address);
      const mask = ipToInt(address.netmask);
      const first = ((ip & mask) + 1) >>> 0;
      const last = ((ip | (~mask >>> 0)) - 1) >>> 0;
      const count = last >= first ? last - first + 1 : 0;

      if (count > MAX_HOSTS) {
        throw new Error(`${name} contains ${count} hosts; refusing to scan more than ${MAX_HOSTS}`);
      }

      networks.push({ name, address: address.address, first, last });
    }
  }

  return networks;
}
