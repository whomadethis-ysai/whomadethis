import { mockRequest } from "../../../packages/editor-sdk/src/mock";

process.on("message", async ({id, method, path, body}: {id:number; method:string; path:string; body:unknown}) => {
  const study = process.env.COWRITE_FIXTURE_STUDY === "1";
  try {
    process.send?.({id, value:await mockRequest(method,path,body,study ? "study" : "local", ["rubric-copyright", "junhyun-review"])});
  } catch (error) {
    process.send?.({id, error: error instanceof Error ? {message:error.message} : error});
  }
});
process.on("disconnect", () => process.exit(0));
