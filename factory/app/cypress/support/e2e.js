Cypress.on("uncaught:exception", (error) => {
  if (error.message.startsWith("ResizeObserver loop ")) {
    return false;
  }
  return undefined;
});
