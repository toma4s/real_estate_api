import { registerDecorator, ValidationOptions } from 'class-validator';

/**
 * Limits the UTF-8 byte length of a string. bcrypt silently ignores bytes after
 * the 72nd, so password fields must be checked in bytes, not characters.
 */
export function MaxBytes(
  maxBytes: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'maxBytes',
      target: target.constructor,
      propertyName: String(propertyName),
      options: {
        message: `$property must be at most ${maxBytes} bytes`,
        ...options,
      },
      constraints: [maxBytes],
      validator: {
        validate(value: unknown, args) {
          if (typeof value !== 'string') return false;
          const limit = args?.constraints[0] as number;
          return Buffer.byteLength(value, 'utf8') <= limit;
        },
      },
    });
  };
}
