import { scanPortRange } from "./net/port-scan.js";
import { wirelessNetworks } from "./net/wireless-interface.js";

const PORT = 1337;

const networks = await wirelessNetworks();

if (!networks.length) {
  throw new Error("No active Linux wireless IPv4 interface found");
}

for (const network of networks) {
  console.log(`Scanning Wi-Fi interface ${network.name} (${network.address})`);

  const found = await scanPortRange(network, PORT);

  for (const host of found) {
    console.log(`Line-us candidate: ${host}:${PORT}`);
  }
}
