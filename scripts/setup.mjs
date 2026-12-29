import { copyFile, chmod, constants, mkdir } from "node:fs/promises";

const file = "config/config.local.json";
await mkdir("data", { recursive: true });
try {
  await copyFile("config/config.example.json", file, constants.COPYFILE_EXCL);
  await chmod(file, 0o600);
  console.log(`Created ${file}. Set ownerUsername and the Minecraft address, then run npm run doctor.`);
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log(`Keeping existing ${file}. Run npm run doctor to check it.`);
}
