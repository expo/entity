import { BufferField, DateField } from '@expo/entity';

export type RedisFieldTransformer =
  | {
      readonly write: (val: Date) => string;
      readonly read: (val: any) => any;
    }
  | {
      readonly write: (val: Buffer) => string | null;
      readonly read: (val: any) => any;
    };

export const redisTransformerMap: ReadonlyMap<string, RedisFieldTransformer> = new Map<
  string,
  RedisFieldTransformer
>([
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
      write: (val: Date): string => val?.toISOString() ?? null,
      read: (val: any): any => (val ? new Date(val) : val),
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
      write: (val: Buffer): string | null => (val ? val.toString('base64') : null),
      read: (val: any): any => (typeof val === 'string' ? Buffer.from(val, 'base64') : val),
    },
  ],
]);
