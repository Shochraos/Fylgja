// A built frontend whose handler fails: the API server must answer its fixed 500 without the error text.
export default {
  fetch() {
    throw new Error('FRONTEND_HANDLER_CANARY');
  },
};
