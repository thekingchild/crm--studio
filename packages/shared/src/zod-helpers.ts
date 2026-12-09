import { z } from 'zod';

type UnwrapDefault<T> = T extends z.ZodDefault<infer Inner> ? UnwrapDefault<Inner> : T extends z.ZodOptional<infer Inner> ? UnwrapDefault<Inner> : T;

/**
 * Zod v4-safe `.partial()` helper for PATCH/update schemas.
 * Unwraps outer `.default(...)` / `.optional()` wrappers so omitted keys remain `undefined`
 * instead of silently overwriting existing fields with create-schema defaults.
 */
export function partialSchema<T extends z.ZodRawShape>(schema: z.ZodObject<T>): z.ZodObject<{ [K in keyof T]: z.ZodOptional<UnwrapDefault<T[K]>> }> {
  const nextShape: Record<string, z.ZodTypeAny> = {};
  for (const [key, rawField] of Object.entries(schema.shape)) {
    let field = rawField as z.ZodTypeAny;
    while (field instanceof z.ZodDefault || field instanceof z.ZodOptional) {
      field = field.unwrap() as z.ZodTypeAny;
    }
    nextShape[key] = field.optional();
  }
  return z.object(nextShape) as unknown as z.ZodObject<{ [K in keyof T]: z.ZodOptional<UnwrapDefault<T[K]>> }>;
}
