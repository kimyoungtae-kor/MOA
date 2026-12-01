# 문구박스 정렬 검사

정해진 ALIGN-01~10을 실제 브라우저에서 실행한다. 검사마다 별도 임시 context를 사용하고 결과는 저장소 밖에 남긴다. 실행기는 정렬 기능을 구현하거나 좌표를 바꿔 통과시키지 않는다.

## 설치

Node.js 22 이상에서 저장소 최상위 폴더에서 실행한다.

```bash
npm ci
```

기존 Chrome/Edge 또는 설치된 Playwright Chromium을 사용한다. 브라우저가 없다면 아래 명령으로 준비한다. 다운로드는 검사 실행 중 자동으로 진행하지 않는다.

```bash
npx playwright install chromium
```

검사용 Playwright 버전은 package.json과 package-lock.json에 고정되어 있다. 배포된 편집기는 이 패키지를 로드하지 않는다.

## 준비 검사

```bash
npm run test:alignment:runner
npm run test:alignment
```

두 번째 명령은 기본적으로 비어 있는 4191 포트에 이 저장소의 서버를 직접 띄우고, 검사가 끝나면 자신이 띄운 서버/브라우저만 닫는다. 포트가 이미 사용 중이면 다른 프로세스를 종료하지 않고 실행기 오류로 남긴다. 4173/4174/4180/4184는 사용하지 않는다.

기본 결과 폴더는 `../task5-results/preparation-실행시각/`이다. 기존 결과를 덮어쓰지 않는다. 경로를 정하려면 저장소 밖의 새 폴더를 지정한다.

```bash
npm run test:alignment -- --phase preparation --out ../task5-results/baseline-01
```

직접 띄운 검사 서버에 연결하려면 아래와 같이 사용한다. 파일 해시를 대조해 다른 코드가 서비스되는 경우 중단한다.

```bash
npm run dev -- --port 4191
# 다른 터미널
npm run test:alignment -- --base-url http://127.0.0.1:4191/ --out ../task5-results/baseline-02
```

## 결과 읽기

- report.json: 정확10개 결과, 실패 이유, 실제 실행 환경, 현재 HEAD/dirty 상태, 파일 해시, 시작/종료 시각.
- ALIGN-01.json~ALIGN-10.json: 초기/최종 문서와 저장본, 저장 put 관측, no-op/연속 입력 관측.
- ALIGN-01.png~ALIGN-10.png: 각 검사의 실제 화면.
- summary.txt: 통과/실패/미실행 요약.

종료코드는 0=10개 모두PASS, 1=관찰된FAIL 있음, 2=FAIL 없이 미실행/실행기 오류다. FAIL이 하나라도 있으면 오류 회차는1이다. 미실행을 PASS로 계산하지 않고 여러 회차 결과를 합치지 않는다. 준비 검사는 A/B 실험의 시간·요청·오류 실적이 아니다.

## 실제 A/B 회차

먼저 검사 파일까지 포함한 소스를 commit/push하고 플랫폼에 실제 시작 기록을 남긴다. A/B의 검사 시점에는 검사 대상 코드를 먼저 commit으로 고정한 깨끗한 작업 트리를 사용한다.

```bash
npm run test:alignment -- --phase A --process-record 실제_과정기록_ID --manifest-sha256 S0에서_보존한_64자리해시
# B의 검사 시점
npm run test:alignment -- --phase B --process-record 실제_과정기록_ID --manifest-sha256 S0에서_보존한_64자리해시
```

실제 ID와 S0 준비 때 원장에 보존한 manifest.json SHA-256을 넣는다. 현재 checkout에서 새로 만든 다른 manifest 값으로 바꾸지 않는다. 실행기는 플랫폼 기록의 진위를 확인하거나 전체 AI 세션 사용량을 측정하지 않는다. 전체 작업 시간/요청 수와 플랫폼4단계는 별도 원장에서 기록한다. B는 A 종료 코드와 인계문서만 받고 새 대화·새 작업 폴더에서 시작한다.

## 고정 파일

feature-spec.md, fixed-ten.md, inputs.json, initial-request.txt와 실행기/패키지의 해시는 manifest.json에 있다. 실행 전에 자동 대조한다. 줄바꿈이 자동 변환되지 않게 .gitattributes를 함께 보존한다.

준비 중 실행기 오류를 고친 경우에만 아래 명령으로 준비 manifest를 다시 만들고 새 baseline을 남긴다. 실제 실험이 시작된 뒤에는 검사/입력/기대값/실행기를 몰래 바꾸지 않는다. manifest 갱신은 플랫폼 시작 기록을 생성하지 않는다.

```bash
npm run alignment:freeze
```

정렬 버튼이 아직 없는 원본에서는 그 부재가 FAIL이어야 정상이다. 첫 준비 실행의 FAIL을 A가 작업한 뒤의 결과로 쓰지 않는다. 개별 검사 중간 단계는 정렬 구현 후 같은 실행기로 실제 확인해야 한다.

검사 방식 참고: [Playwright 독립 context](https://playwright.dev/docs/browser-contexts), [Playwright Library](https://playwright.dev/docs/library).

4190 포트는 현재 Fetch에서 `bad port`로 거부되어4191로 정했다. 브라우저 제한을 해제하는 실행 옵션을 사용하지 않는다.

## 실행기 보완 v1.1 (2026-12-01)

고정10개ID·입력문서·목표좌표·최초요청은 유지한다. 실행기 보완은 실제 A/B 시작 전 준비다. 저장 검사는 의도한 문서/현재문서/실제저장본 셋을 대조하고, 현재 비율 한정 범위는 연속 명령 단계에서도 확인한다. 입력 간격이700ms를 넘긴 경우는 NOT_RUN으로 분리한다. 멈춘 초기화/증거읽기/종료도 제한시간 안에 끝내고 결과를 남긴다.

`--browser-path` 또는 MOA_CHROME_PATH를 명시했는데 파일이 없으면 다른 브라우저로 자동 전환하지 않고 실행기 오류로 끝낸다. 선택 방식·실행파일이름/해시·실제브라우저버전을 결과JSON에 남긴다.

실제 A/B 회차에서는 저장소 루트가 이 프로젝트인지, 필수파일이Git추적대상이며기록commit의내용과일치하는지도읽기검사한다. Git작업이나플랫폼시작기록은자동으로수행하지않는다. 갱신된manifest값을S0원장에보존하고이전준비시도와구분한다.
