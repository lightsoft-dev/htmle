# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

HTMLE는 HTML 문서 `<head>`에 `<script src="htmle.js"></script>` 한 줄만 추가하면, 해당 페이지를 브라우저에서 노션/마크다운처럼 시각적으로 인라인 편집할 수 있게 해주는 경량 에디터입니다. 편집 내용은 File System Access API를 통해 **원본 `.html` 파일을 직접 덮어씁니다**.

- 빌드 도구, 패키지 매니저, 의존성, 테스트 러너가 **없습니다**. 순수 Vanilla JS 단일 파일입니다.
- 전체 로직은 `htmle.js`의 단일 IIFE (`(function(){ 'use strict'; ... })()`)에 담겨 있고, 전역 변수를 노출하지 않습니다.

## 실행 / 개발

원본 파일 직접 저장(File System Access API)은 `file://`에서 동작하지 않으므로 **로컬 서버에서 Chromium 기반 브라우저(Chrome/Edge)로** 띄워야 합니다.

```bash
npx serve .              # 또는
python3 -m http.server 8080
```

그 후 브라우저에서 `demo.html`을 열고 → 상단 툴바의 **파일 연결** 버튼으로 편집 대상 `.html`을 선택하면 자동 저장이 활성화됩니다. 코드를 수정한 뒤에는 페이지를 새로고침해야 변경된 `htmle.js`가 반영됩니다.

> `demo.html`은 스크립트를 `/htmle.js`(절대 경로)로 참조하므로 서버 루트에서 서빙해야 합니다. README는 `htmle.js`(상대 경로)로 안내합니다.

## 아키텍처

`htmle.js`는 위에서 아래로 섹션 주석(`/* ---------- ... ---------- */`)으로 구분된 함수들의 모음이며, 다음 흐름으로 동작합니다.

**`init()` (파일 맨 아래)가 진입점입니다.** `DOMContentLoaded`에서 호출되며 순서대로:
1. `loadBackup()` — localStorage 백업이 있으면 복구 여부를 묻고, 복구 시 `document.write`로 문서를 통째로 교체한 뒤 `init`을 재귀 재실행
2. `injectStyles()` / `createToolbar()` / `createSlashMenu()` — UI 주입
3. `makeEditable()` — `CONFIG.editableSelector`에 매칭되는 요소에 `contentEditable` 부여
4. `bindEvents()` — 전역 이벤트 위임 등록
5. `restoreFileHandle()` — IndexedDB에 저장된 파일 핸들을 복원해 자동 저장/감시 재개

핵심 상태와 설정은 파일 상단의 **`CONFIG`** (상수)와 **`state`** (가변 런타임 상태) 두 객체에 집중되어 있습니다. 새 기능을 추가할 때는 가급적 이 두 객체를 통해 상태를 관리하세요.

### 주요 서브시스템 (서로 맞물리는 부분)

- **편집 가능 요소 판별**: `CONFIG.editableSelector` (`p, h1~h6, li, blockquote, td, th, figcaption, [data-editable]`)가 어떤 요소를 편집 가능하게 만들지 결정합니다. `.htmle-ui` 클래스가 붙은 자체 UI 요소는 `isEditable()`에서 항상 제외됩니다 — 새 함수에서 편집 대상을 다룰 때 이 가드를 반드시 지켜야 에디터 UI 자체를 편집/저장하는 사고를 막을 수 있습니다.

- **직렬화 (`serializeDocument()`)**: 저장 직전에 동적으로 주입한 UI(`state.toolbar`, `state.slashMenu`)를 DOM에서 잠깐 떼어내고 `document.documentElement.outerHTML`을 직렬화한 뒤 다시 붙입니다. **에디터 UI가 저장 결과물에 섞여 들어가지 않게 하는 핵심 장치**이므로, 새로운 영구 DOM 요소를 추가하면 이 함수의 제외 목록도 갱신해야 합니다.

- **저장 (`saveDocument` / `scheduleAutoSave`)**: 모든 편집 동작은 `scheduleAutoSave()`(1초 debounce, `CONFIG.autoSaveDelay`)를 호출합니다. 파일 핸들이 있으면 `createWritable()`로 원본을 덮어쓰고, 없으면 `backupToLocalStorage()` + 경고 상태로 폴백합니다. File System Access API 미지원 브라우저는 `downloadFallback()`으로 `.html` 다운로드.

- **파일 핸들 영속화 (IndexedDB)**: `showOpenFilePicker`로 얻은 `FileSystemFileHandle`을 IndexedDB(`CONFIG.dbName`/`storeName`/`handleKey`)에 저장합니다. localStorage에는 핸들을 직렬화할 수 없기 때문에 IndexedDB를 사용합니다. 재방문 시 `restoreFileHandle()`이 권한(`queryPermission`/`requestPermission`)을 확인하고 복원합니다.

- **외부 변경 동기화 (`startFileWatcher`/`checkFileChange`)**: 3초마다 파일의 `lastModified`를 폴링해, 외부(예: VS Code)에서 바뀌면 `location.reload()`로 페이지를 새로고침합니다. **타이핑 중(`state.isTyping`)에는 동기화를 보류**(`state.syncPending`)했다가 `focusout` 시점에 처리합니다 — 편집 중 갑작스런 리로드로 입력이 날아가는 것을 방지하는 의도입니다.

- **마크다운 단축키 (`handleInput`)**: `document`에 캡처 단계로 위임된 `input` 핸들러가 편집 중 요소의 `textContent`를 정규식으로 검사해 `# `, `- `, `> `, ` ``` `, `---`, `/` 등을 감지하고 요소를 교체합니다(`replaceElement`/`convertToList` 등). 요소를 새로 만들 때마다 `el.contentEditable = state.isEditing ? 'true' : 'false'`를 직접 설정하고 `setCaret()`으로 커서를 복원하는 패턴을 따릅니다.

- **슬래시 커맨드**: 빈 줄에서 `/` 입력 시 `slashCommands` 배열을 기반으로 `state.slashMenu`를 띄웁니다. 키보드 내비게이션(`handleSlashKeydown`)과 `state.slashIndex`/`slashTarget`으로 상태를 추적합니다. 메뉴 항목을 추가하려면 `slashCommands` 배열에 `{id, label, icon}`을 넣고, `id`가 HTML 태그명과 매핑되도록(`applySlashCommand` 참고) 합니다.

- **서식 적용**: 인라인 서식(bold/italic 등)은 레거시 `document.execCommand`를 사용합니다(`exec`/`setBlock`). 툴바 버튼 상태는 `selectionchange`마다 `updateToolbarState()`가 `queryCommandState`로 갱신합니다.

### 주의해야 할 동작상의 함정

- **`init()`의 재귀**: 백업 복구는 `document.write`로 DOM 전체를 교체하므로 기존 이벤트 리스너/UI가 모두 사라집니다. 그래서 `setTimeout(init, 0)`으로 다시 초기화합니다.
- **`alert`/`confirm`/`prompt` 사용**: 현재 코드는 파일 연결 실패 안내(`alert`), 백업 복구 확인(`confirm`), 링크/이미지 입력(`prompt`)에 브라우저 모달을 사용합니다. 브라우저 자동화 도구로 이 페이지를 테스트할 때 모달이 뜨면 세션이 멈출 수 있으니 주의하세요.
- **`z-index`**: 툴바/슬래시 메뉴는 `2147483647`(최대값)에 가깝게 설정되어 호스트 페이지 위에 항상 표시됩니다.
- 코드/주석은 영어, 사용자 대상 UI 문자열은 한국어입니다. 새 코드도 이 관례를 따르세요.
