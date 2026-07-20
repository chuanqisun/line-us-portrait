import net from "node:net";

import { intToIp } from "./wireless-interface.js";

const CONNECT_TIMEOUT_MS = 400;
const CONCURRENCY = 64;

function probe(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open ? host : null);
    };

    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function scanPortRange({ first, last }, port) {
  const hosts = [];

  for (let value = first; value <= last; value++) {
    hosts.push(intToIp(value));
  }

  const found = [];
  let cursor = 0;

  async function worker() {
    while (cursor < hosts.length) {
      const host = hosts[cursor++];
      const result = await probe(host, port);
      if (result) found.push(result);
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, hosts.length) }, () => worker()));

  return found;
}
