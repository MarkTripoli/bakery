import { before } from "node:test";

before(() => {
  delete process.env.NODE_TEST_CONTEXT;
});
