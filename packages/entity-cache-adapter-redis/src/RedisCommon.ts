import type { FieldTransformer } from '@expo/entity';
import { BufferField, DateField, FloatField } from '@expo/entity';

// Distinguishes encoded numbers from the strings that Postgres `numeric` columns load as by default
const ENCODED_NUMBER_PREFIX = 'number:';

export const redisTransformerMap = new Map<string, Required<FieldTransformer<any>>>([
  [
    DateField.name,
    {
      /**
       * All Redis fields are serialized to JSON before being written.
       * In the case of dates, they need to be explicitly reconstructed
       * as JavaScript Date objects upon retrieval. We also explicitly
       * serialize them to ISO strings to ensure no underlying Redis
       * changes affect the fields.
       *
       * Write behavior: Value to write will always be either a Date or null.
       *                 Behavior is to pass through null and convert dates
       *                 to ISO strings.
       * Read behavior:  Value will always be either null or an ISO string.
       *                 behavior is to convert ISO strings back into Date
       *                 objects and pass through null.
       */
      write: (val: Date) => val?.toISOString() ?? null,
      read: (val: any) => (val ? new Date(val) : val),
    },
  ],
  [
    BufferField.name,
    {
      /**
       * All Redis fields are serialized to JSON before being written.
       * In the case of buffers, they need to be explicitly reconstructed
       * as JavaScript Buffer objects upon retrieval. We also explicitly
       * serialize them to base64 strings to ensure no underlying Redis
       * changes affect the fields.
       *
       * Write behavior: Value to write will always be either a Buffer or null.
       *                 Behavior is to pass through null and convert buffers
       *                 to base64 strings.
       * Read behavior:  Value will always be either null or a base64 string.
       *                 behavior is to convert base64 strings back into Buffer
       *                 objects and pass through null.
       */
      write: (val: Buffer) => (val ? val.toString('base64') : null),
      read: (val: any) => (val === null || val === undefined ? val : Buffer.from(val, 'base64')),
    },
  ],
  [
    FloatField.name,
    {
      /**
       * All Redis fields are serialized to JSON before being written.
       * JSON.stringify writes NaN, Infinity, and -Infinity as null and
       * -0 as 0, so we explicitly serialize these floats as prefixed strings.
       *
       * Write behavior: Encode NaN, Infinity, -Infinity, and -0 with
       *                 ENCODED_NUMBER_PREFIX and pass through all other values.
       * Read behavior:  Decode strings starting with ENCODED_NUMBER_PREFIX
       *                 back into numbers and pass through all other values.
       *                 Other strings occur when the field is backed by a
       *                 Postgres `numeric` column, which is loaded as a string
       *                 by default (including `'NaN'`, `'Infinity'`, and
       *                 `'-Infinity'`).
       */
      write: (val: number | string | null) => {
        if (Object.is(val, -0)) {
          return `${ENCODED_NUMBER_PREFIX}-0`;
        }
        return typeof val === 'number' && !Number.isFinite(val)
          ? `${ENCODED_NUMBER_PREFIX}${val}`
          : val;
      },
      read: (val: any) =>
        typeof val === 'string' && val.startsWith(ENCODED_NUMBER_PREFIX)
          ? Number(val.slice(ENCODED_NUMBER_PREFIX.length))
          : val,
    },
  ],
]);
