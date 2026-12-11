import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./drizzle/schema.ts",
  out: "./drizzle/migrations",
  dbCredentials: {
    // Our own database (scripts/release/migrate.sh applies migrations in CI).
    url: process.env["DATABASE_URL"] ?? "",
  },
});
