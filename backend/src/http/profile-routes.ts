import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { parseDisplayName } from '../auth/display-name';
import { parsePhoto } from '../profile/photo-data';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { signedInResponse } from './auth-schemas';
import { jsonBody, jsonObject, limitedJsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { photoBody, photoBodyBytes, profileBody } from './profile-schemas';
import { sessionGuard, signedInFailures } from './session-guard';
import { userJson } from './user-json';
import { writeFailures, writeGuards } from './write-guards';

const renameFailures = [...writeFailures, ...signedInFailures, 'displayNameInvalid'] as const;

const uploadFailures = [...writeFailures, ...signedInFailures, 'photoInvalid', 'photoTooLarge'] as const;

const photoReadFailures = [...signedInFailures, 'notFound'] as const;

const removeFailures = [...writeFailures, ...signedInFailures] as const;

const binaryImage = { schema: { type: 'string' as const, format: 'binary' } };

export function createProfileRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const photoWrites = writeGuards(context.settings.publicUrl, photoBodyBytes);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .patch(
      '/',
      describeRoute({
        summary: 'Change your display name',
        requestBody: requiredJsonBody,
        responses: { 200: describedJson('Display name changed', signedInResponse), ...failureResponses(...renameFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(profileBody),
      async (c) => {
        const parsed = parseDisplayName(c.req.valid('json').displayName);
        if ('reason' in parsed) return fail(c, parsed.reason);
        const renamed = await context.users.setDisplayName(c.var.user.id, parsed.displayName, context.clock());
        return renamed === undefined ? fail(c, 'signInRequired') : c.json({ user: userJson(renamed) }, 200);
      },
    )
    .put(
      '/photo',
      describeRoute({
        summary: 'Upload your profile photo, a PNG or JPEG of at most 2 MiB as standard base64',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Photo saved' }, ...failureResponses(...uploadFailures) },
      }),
      photoWrites,
      signedIn,
      limitedJsonObject(photoBodyBytes),
      jsonBody(photoBody),
      async (c) => {
        const body = c.req.valid('json');
        const parsed = parsePhoto({ contentType: body.contentType, data: body.data });
        if ('reason' in parsed) return fail(c, parsed.reason);
        const saved = await context.photos.replace(c.var.user.id, parsed.photo, context.clock());
        return saved === 'saved' ? c.body(null, 204) : fail(c, 'signInRequired');
      },
    )
    .get(
      '/photo',
      describeRoute({
        summary: 'Show your profile photo',
        responses: {
          200: { description: 'The photo as uploaded', content: { 'image/png': binaryImage, 'image/jpeg': binaryImage } },
          ...failureResponses(...photoReadFailures),
        },
      }),
      signedIn,
      async (c) => {
        const photo = await context.photos.read(c.var.user.id);
        if (photo === undefined) return fail(c, 'notFound');
        return c.body(Uint8Array.from(photo.bytes), 200, { 'Content-Type': photo.contentType, 'Content-Disposition': 'inline' });
      },
    )
    .delete(
      '/photo',
      describeRoute({
        summary: 'Remove your profile photo',
        description: bodylessWrite,
        responses: { 204: { description: 'Photo removed, or there was none' }, ...failureResponses(...removeFailures) },
      }),
      writes,
      signedIn,
      async (c) => {
        await context.photos.remove(c.var.user.id);
        return c.body(null, 204);
      },
    );
}
