import { copyFile, constants } from "node:fs/promises";

const file = "config/config.local.json";
try {
  await copyFile("config/config.example.json", file, constants.COPYFILE_EXCL);
  console.log(`Created ${file}. Set ownerUsername and the Minecraft address, then run npm run doctor.`);
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log(`Keeping existing ${file}. Run npm run doctor to check it.`);
}
