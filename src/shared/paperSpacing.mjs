/**
 * 真题卷阅读：PDF 抽取丢空格修复（纯函数，无任何依赖）。
 *
 * PDF 文字层常把相邻文本块直接拼在一起："passage.Read"、"Athens,Georgia"、
 * "Club(who'd"、"death)tracked"、"TreeThat"。这里只在能确定该有空格的位置
 * 插入空格，不删除、不替换任何原字符；同一输入结果恒定（幂等）。
 *
 * 两类位置刻意不拆，保证上层解析规则（题号 \d{2}\.、选项 [A-O]\)）仍能命中：
 *  - 两位题号后的点，后接大写字母（"46.What"）；
 *  - 行首选项/段落标号 "A)" 后接大写字母（"A)In the city"、"A)alleviate"）。
 */

function isAsciiLetter(ch) {
  return !!ch && /[A-Za-z]/.test(ch);
}

function isAsciiDigit(ch) {
  return !!ch && /[0-9]/.test(ch);
}

function isLowerAscii(ch) {
  return !!ch && ch >= "a" && ch <= "z";
}

function isUpperAscii(ch) {
  return !!ch && ch >= "A" && ch <= "Z";
}

/** 当前位置的 ")" 是否是行首选项/段落标号（A)–O)）的收尾。 */
function isMarkerParen(src, i) {
  const before = src[i - 1] || "";
  if (!/^[A-O]$/.test(before)) return false;
  return i - 2 < 0 || /\s/.test(src[i - 2]);
}

/** 当前位置的 "." 是否紧跟两位题号（46. / 36.）。 */
function isQuestionDot(src, i) {
  return isAsciiDigit(src[i - 1]) && isAsciiDigit(src[i - 2]) && !isAsciiDigit(src[i - 3]);
}

/**
 * @param {string} input 原文
 * @returns {{ text: string, map: number[], inverse: number[] }}
 *  - text：修复后的展示文本；
 *  - map[新下标] = 对应原文字符下标（插入的空格指向其后的原字符），map[text.length] = 原文长度；
 *  - inverse[原下标] = 该原字符在新文本中的下标，inverse[原文长度] = text.length。
 * 用 inverse 可把展示文本上的选区换算回原文偏移（落库的标记/长难句仍按原文偏移保存）。
 */
export function repairSpacingWithMap(input) {
  const src = String(input == null ? "" : input);
  const n = src.length;
  const out = [];
  const map = [];
  const inverse = new Array(n + 1);

  for (let i = 0; i < n; i += 1) {
    const c = src[i];
    const prev = src[i - 1] || "";
    const next = src[i + 1] || "";
    let space = false;

    if (next && next !== " " && next !== "\t" && next !== "\n") {
      if (c === "." || c === "!" || c === "?") {
        const decimal = c === "." && isAsciiDigit(prev) && isAsciiDigit(next);
        // 首字母缩写内部不拆：U.S.rate / e.g.something 里 U. / e. 后面仍是「字母.」
        const initialism = c === "." && isAsciiLetter(prev) && isAsciiLetter(next) && src[i + 2] === ".";
        // 两位题号后的点保留粘连，题号解析依赖 \d{2}\.(?=[A-Z])
        const questionNo = c === "." && isQuestionDot(src, i) && isUpperAscii(next);
        if (!decimal && !initialism && !questionNo && (isAsciiLetter(next) || next === "(")) space = true;
      } else if (c === "," || c === ";" || c === ":") {
        if (isAsciiLetter(next) || next === "(" || next === '"' || next === "“") space = true;
      } else if (c === ")" || c === "]" || c === "%" || c === "”") {
        if (isAsciiLetter(next) || next === "(") {
          // 选项/段落标号后接大写字母保持原样（"A)In"），解析正则依赖 [A-O]\)(?=[A-Z])
          const marker = c === ")" && isMarkerParen(src, i) && isUpperAscii(next);
          if (!marker) space = true;
        }
      } else if (c === '"') {
        if ((isAsciiLetter(next) || next === "(") && (isAsciiLetter(prev) || /[.,!?;:]/.test(prev))) space = true;
      } else if (isAsciiLetter(c) && next === "(") {
        space = true;
      } else if (isAsciiLetter(c) && next === "“") {
        // 开引号前缺空格：been“100% renewable” → been “100% renewable”
        space = true;
      } else if (isAsciiDigit(c) && isAsciiLetter(next)) {
        // 选词填空空格编号紧贴单词：26stress → 26 stress（仅 26–35，排除 28th 这类序数）
        const two = `${prev}${c}`;
        const ordinal = /^(?:st|nd|rd|th)(?![A-Za-z])/i.test(src.slice(i + 1, i + 4));
        if (isAsciiDigit(prev) && !isAsciiDigit(src[i - 2]) && /^(?:2[6-9]|3[0-5])$/.test(two) && !ordinal) space = true;
      } else if (isLowerAscii(c) && isUpperAscii(next)) {
        // 粘连的两个单词：左侧至少两个小写字母且不是驼峰内部（YouTube 不拆），右侧大写开头且后接两个小写（TreeThat → Tree That）
        const left = isLowerAscii(src[i - 1]) && isLowerAscii(c) && !isUpperAscii(src[i - 2]);
        const tail = src.slice(i + 1, i + 4);
        if (left && isUpperAscii(tail[0]) && isLowerAscii(tail[1]) && isLowerAscii(tail[2])) space = true;
      }
    }

    inverse[i] = out.length;
    out.push(c);
    map.push(i);
    if (space) {
      out.push(" ");
      map.push(i + 1);
    }
  }
  inverse[n] = out.length;
  map.push(n);
  return { text: out.join(""), map, inverse };
}

/** 只取修复后的展示文本。 */
export function repairSpacing(input) {
  return repairSpacingWithMap(input).text;
}
