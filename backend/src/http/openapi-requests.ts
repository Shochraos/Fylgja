export const requiredJsonBody = { required: true, content: {} };

export const bodylessWrite =
  'This request has no body, but like every request other than GET it must send Content-Type: application/json and an allowed Origin header.';
