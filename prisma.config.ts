import { config } from "dotenv";
import { defineConfig } from "prisma/config";

const nodeEnv = process.env.NODE_ENV ?? "development";
const envFiles =
  nodeEnv === "production" ? [".env.production"] : [`.env.${nodeEnv}`, ".env"];

for (const path of envFiles) {
  config({ path });
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
