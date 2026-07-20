import { readFile } from "node:fs/promises";
import net from "node:net";

const host = "192.168.41.178";

const client = new net.Socket();

const gcodeRaw = await readFile("data/output/output.gcode", { encoding: "utf-8" });

const commands = gcodeRaw.trim().split("\n");

let cmdIndex = 0;

client.connect(1337, host, function () {
  console.log("Connected");
  cmdIndex = -1;
});

client.on("data", function (data) {
  console.log("Received: " + data);

  // last command (or connecting) was successfull, so let's send a new command
  if (data.indexOf("hello") == 0 || data.indexOf("ok ") == 0) {
    cmdIndex++;
    console.log("Sending: " + commands[cmdIndex]);
    client.write(commands[cmdIndex] + "\x00\n");
  }

  if (data.indexOf("error") == 0) {
    console.log("Error in command " + cmdIndex);
    console.log("Disconnecting...");
    client.destroy();
  }

  // reached end of command array
  if (cmdIndex == commands.length) {
    console.log("Finished!");
    client.destroy();
  }
});

client.on("close", function () {
  console.log("Connection closed");
});
