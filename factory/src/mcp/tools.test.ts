import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { TOOLS } from "./tools.ts";

describe("TOOLS", () => {
  test("each row of TOOLS has a name of the factory, a description, and a valid input form", () => {
    for (const [name, tool] of Object.entries(TOOLS)) {
      expect(name).toMatch(/^factory_[a-z]+(_[a-z]+)*$/);
      expect(tool.description.trim()).not.toBe("");

      const form = z.toJSONSchema(z.object(tool.input));
      expect(form.type).toBe("object");
      for (const [argument, schema] of Object.entries(form.properties ?? {})) {
        expect(schema, `the argument ${argument} of ${name} has no description`).toHaveProperty("description");
      }
    }
  });
});
