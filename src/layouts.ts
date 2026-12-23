// Keyboard layouts without Latin letters. A key typed as a command, in
// normal or visual mode, is the key in the same place on a US keyboard,
// so that with a Russian layout о moves down as j does. Each row gives the
// US keys, then what the layout types on them. Where two layouts put one
// letter in different places, the one listed first wins.

const US = [
	"`qwertyuiop[]asdfghjkl;'zxcvbnm,./",
	"~QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?",
];

const LAYOUTS: Array<[us: string, typed: string]> = [
	// Russian, ЙЦУКЕН.
	[US[0], "ёйцукенгшщзхъфывапролджэячсмитьбю."],
	[US[1], "ЁЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,"],
	// Ukrainian and Belarusian, where they differ from Russian.
	["s]'\\", "іїєґ"],
	["S}\"|", "ІЇЄҐ"],
	["oO", "ўЎ"],
	// Greek.
	["wertyuiopasdfghjklzxcvbnm", "ςερτυθιοπασδφγηξκλζχψωβνμ"],
	["ERTYUIOPASDFGHJKLZXCVBNM", "ΕΡΤΥΘΙΟΠΑΣΔΦΓΗΞΚΛΖΧΨΩΒΝΜ"],
	// Hebrew.
	["ertyuiopasdfghjkl;zxcvbnm,.", "קראטוןםפשדגכעיחלךףזסבהנמצתץ"],
	// Arabic.
	["`qwertyuiop[]asdfghjkl;'zxcvnm,./", "ذضصثقفغعهخحجدشسيبلاتنمكطئءؤرىةوزظ"],
	// Persian, where it differs from Arabic.
	["]d;'\\C", "چیکگپژ"],
	// Georgian.
	["qwertyuiopasdfghjklzxcvbnm", "ქწერტყუიოპასდფგჰჯკლზხცვბნმ"],
	["WRTSJZC", "ჭღთშჟძჩ"],
	// Korean, dubeolsik.
	["qwertyuiopasdfghjklzxcvbnm", "ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡ"],
	["QWERTOP", "ㅃㅉㄸㄲㅆㅒㅖ"],
];

const US_KEYS = new Map<string, string>();
for (const [us, typed] of LAYOUTS) {
	const keys = [...typed];
	[...us].forEach((key, index) => {
		// A layout's own punctuation, such as Russian's . on the US /, is
		// the key Dim already knows.
		if (keys[index] > "~" && !US_KEYS.has(keys[index])) {
			US_KEYS.set(keys[index], key);
		}
	});
}

// The key a layout's key is on a US keyboard, as Dim names keys: <C-о> is
// <C-j>. Undefined for a key no layout here types.
export function usKey(key: string): string | undefined {
	const named = /^<((?:[CMS]-)+)(.)>$/u.exec(key);
	const char = named ? named[2] : key;
	const us = US_KEYS.get(char);
	if (us === undefined) {
		return undefined;
	}
	return named
		? `<${named[1]}${named[1].includes("C-") ? us.toLowerCase() : us}>`
		: us;
}
