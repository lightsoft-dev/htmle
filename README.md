# HTMLE

HTML 문서 상단에 `<script>` 하나만 추가하면 브라우저에서 마크다운처럼 시각적으로 편집할 수 있는 경량 에디터입니다.

## 사용법

```html
<!doctype html>
<html>
<head>
  <script src="htmle.js"></script>
</head>
<body>
  <h1>제목</h1>
  <p>이 문장을 클릭해서 바로 수정하세요.</p>
</body>
</html>
```

## 기능

- **직접 시각 편집**: `p`, `h1~h6`, `li`, `blockquote`, `td`, `th` 등을 `contenteditable`로 전환
- **상단 툴석체**: Bold, Italic, Heading, List, Quote, Link, Image 등
- **이미지 삽입**: 드래그앤드롭 또는 파일 선택으로 Base64 inline 이미지 삽입
- **마크다운 단축키**: `# `, `## `, `- `, `> `, `---`, `` ``` ``
- **슬래시 커맨드**: 빈 줄에서 `/` 입력 시 블록 메뉴
- **원본 파일 자동 저장**: File System Access API로 원본 `.html`을 직접 덮어씀
- **외부 변경 주기적 동기화**: VS Code 등 다른 프로그램에서 파일을 수정하면 브라우저에 자동 반영 (타이핑 중에는 지연)
- **동기화 상태 배지**: 상단 상태 표시줄에 저장/동기화 상태 표시
- **localStorage 백업**: 저장 실패 시 자동 복구

## 원본 파일 직접 저장하기

브라우저 보안 정책상 JavaScript는 사용자의 파일 시스템에 직접 쓸 수 없습니다. 따라서 다음 조건이 필요합니다.

1. **Chromium 기반 브라우저** 사용 (Chrome, Edge, Opera, Brave 등)
2. **로컬 서버**에서 실행 (`file://` 프로토콜은 지원하지 않을 수 있음)

   ```bash
   npx serve .
   # 또는
   python3 -m http.server 8080
   ```

3. 상단의 **파일 연결** 버튼을 클릭하고 편집 중인 `.html` 파일을 선택
4. 이후 편집 내용은 자동으로 원본 파일에 저장됩니다
5. 다른 프로그램에서 같은 파일을 수정하면 3초마다 감지해서 브라우저 화면을 자동으로 새로고침합니다 (타이핑 중에는 잠시 지연)

## 브라우저 지원

- 최상의 경험: Chrome, Edge 등 Chromium 기반 브라우저
- 다른 브라우저: 편집 기능은 동작하지만, 원본 파일 직접 저장은 불가능하고 `.html` 다운로드 폰백 사용

## 파일 구조

```
htmle.js      # 메인 라이브러리 (Vanilla JS 단일 파일)
demo.html     # 사용 예시
README.md     # 이 파일
```

## 주의사항

- 원본 파일을 덮어쓰므로 중요한 파일은 백업핵 두세요.
- `localStorage`에 임시 백업이 저장되며, 다음 접속 시 복구 여부를 묻습니다.

## 라이선스

MIT License. 자유롭게 사용·수정·배포할 수 있습니다. 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.
