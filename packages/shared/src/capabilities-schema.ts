/** Zod validation for the shared capability contract; kept off the root barrel. */

import { z } from "zod";
import type { Capability, CapabilityValueType } from "./capabilities.js";

const CAPABILITY_VALUE_TYPES = [
  "boolean",
  "numeric",
  "enum",
  "text",
  "composite",
  "list",
  "unknown",
] as const satisfies readonly CapabilityValueType[];

/** The runtime companion to the `Capability` contract; loose objects keep source extras. */
export const capabilitySchema: z.ZodType<Capability> = z.looseObject({
  kind: z.string(),
  name: z.string().optional(),
  property: z.string().optional(),
  access: z.looseObject({ readable: z.boolean(), writable: z.boolean() }),
  valueType: z.enum(CAPABILITY_VALUE_TYPES),
  range: z.looseObject({ min: z.number().optional(), max: z.number().optional() }).optional(),
  step: z.number().optional(),
  permittedValues: z.array(z.union([z.string(), z.number()])).optional(),
  unit: z.string().optional(),
  features: z.array(z.lazy(() => capabilitySchema)).optional(),
  valueOn: z.union([z.string(), z.number(), z.boolean()]).optional(),
  valueOff: z.union([z.string(), z.number(), z.boolean()]).optional(),
  raw: z.unknown().optional(),
});
