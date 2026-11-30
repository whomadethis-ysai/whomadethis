import { configDefaults, defineConfig } from "vitest/config";

// B6 Judge 테스트(test/judge-b6.test.ts, test/chapter-report-b6.test.ts)는 실제 Python 어댑터를 하위 프로세스로 여러 번 띄움.
// 다른 테스트와 동시에 돌면 CPU를 다퉈 시간이 빠듯한 테스트(chapter-audit 등)가 5초 제한을 넘으므로,
// 나머지 테스트가 모두 끝난 뒤 따로 돌림(groupOrder). 그 밖의 설정은 기본값 그대로.
const B6 = ["test/judge-b6.test.ts", "test/chapter-report-b6.test.ts"];

export default defineConfig({
  test: {
    projects: [
      {extends:true, test:{name:"sdk", exclude:[...configDefaults.exclude, ...B6], sequence:{groupOrder:0}}},
      {extends:true, test:{name:"judge-b6", include:B6, sequence:{groupOrder:1}}},
    ],
  },
});
