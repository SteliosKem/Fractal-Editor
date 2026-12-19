//! Text decoding/encoding for files on disk.
//!
//! The editor always works with `\n`-separated Unicode text; this module
//! remembers how the file was stored (encoding, BOM, line endings) so a save
//! writes it back the same way.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    /// Fallback for bytes that aren't valid UTF-8 (every byte maps to U+0000–U+00FF).
    Latin1,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
    Cr,
}

#[derive(Debug, PartialEq, Eq)]
pub enum DecodeError {
    Binary,
    InvalidUtf16,
}

/// How many leading bytes to scan for NUL when sniffing binary files (same heuristic as git).
const BINARY_SNIFF_LEN: usize = 8000;

pub fn decode(bytes: &[u8]) -> Result<(String, Encoding), DecodeError> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        // A BOM followed by invalid UTF-8 falls through to the Latin-1 path below.
        if let Ok(text) = std::str::from_utf8(rest) {
            return Ok((text.to_owned(), Encoding::Utf8Bom));
        }
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return Ok((utf16(rest, u16::from_le_bytes)?, Encoding::Utf16Le));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return Ok((utf16(rest, u16::from_be_bytes)?, Encoding::Utf16Be));
    }
    if bytes[..bytes.len().min(BINARY_SNIFF_LEN)].contains(&0) {
        return Err(DecodeError::Binary);
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Ok((text.to_owned(), Encoding::Utf8)),
        Err(_) => Ok((latin1(bytes), Encoding::Latin1)),
    }
}

pub fn encode(text: &str, encoding: Encoding) -> Result<Vec<u8>, String> {
    Ok(match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [&[0xEF, 0xBB, 0xBF][..], text.as_bytes()].concat(),
        Encoding::Utf16Le => [0xFF, 0xFE]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect(),
        Encoding::Utf16Be => [0xFE, 0xFF]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
            .collect(),
        Encoding::Latin1 => text
            .chars()
            .map(|c| {
                u8::try_from(u32::from(c))
                    .map_err(|_| format!("the character '{c}' can't be saved in Latin-1"))
            })
            .collect::<Result<_, _>>()?,
    })
}

/// Detect the dominant line ending and normalize all of them to `\n`.
pub fn normalize_line_endings(text: &str) -> (String, LineEnding) {
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let bytes = text.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'\n' if i > 0 && bytes[i - 1] == b'\r' => crlf += 1,
            b'\n' => lf += 1,
            b'\r' if bytes.get(i + 1) != Some(&b'\n') => cr += 1,
            _ => {}
        }
    }
    let ending = if crlf > lf && crlf >= cr {
        LineEnding::Crlf
    } else if cr > lf && cr > crlf {
        LineEnding::Cr
    } else {
        LineEnding::Lf
    };
    let normalized = if crlf + cr == 0 {
        text.to_owned()
    } else {
        text.replace("\r\n", "\n").replace('\r', "\n")
    };
    (normalized, ending)
}

pub fn apply_line_ending(text: &str, ending: LineEnding) -> String {
    match ending {
        LineEnding::Lf => text.to_owned(),
        LineEnding::Crlf => text.replace('\n', "\r\n"),
        LineEnding::Cr => text.replace('\n', "\r"),
    }
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

fn utf16(bytes: &[u8], read: fn([u8; 2]) -> u16) -> Result<String, DecodeError> {
    if !bytes.len().is_multiple_of(2) {
        return Err(DecodeError::InvalidUtf16);
    }
    let units = bytes.as_chunks::<2>().0.iter().map(|c| read(*c));
    char::decode_utf16(units)
        .collect::<Result<String, _>>()
        .map_err(|_| DecodeError::InvalidUtf16)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(text: &str, enc: Encoding) {
        let bytes = encode(text, enc).unwrap();
        assert_eq!(decode(&bytes).unwrap(), (text.to_owned(), enc));
    }

    #[test]
    fn encodings_roundtrip() {
        roundtrip("héllo ✓\n", Encoding::Utf8);
        roundtrip("héllo ✓\n", Encoding::Utf8Bom);
        roundtrip("héllo ✓ 𝄞\n", Encoding::Utf16Le);
        roundtrip("héllo ✓ 𝄞\n", Encoding::Utf16Be);
        roundtrip("caf\u{e9}\n", Encoding::Latin1);
    }

    #[test]
    fn invalid_utf8_falls_back_to_latin1() {
        assert_eq!(
            decode(b"caf\xe9").unwrap(),
            ("café".into(), Encoding::Latin1)
        );
    }

    #[test]
    fn bom_with_invalid_utf8_is_latin1() {
        let bytes = b"\xEF\xBB\xBFcaf\xe9";
        let (text, enc) = decode(bytes).unwrap();
        assert_eq!(enc, Encoding::Latin1);
        assert_eq!(encode(&text, enc).unwrap(), bytes);
    }

    #[test]
    fn empty_file_is_utf8() {
        assert_eq!(decode(b"").unwrap(), (String::new(), Encoding::Utf8));
    }

    #[test]
    fn nul_bytes_mean_binary() {
        assert_eq!(decode(b"\x89PNG\r\n\x1a\n\0\0"), Err(DecodeError::Binary));
    }

    #[test]
    fn latin1_rejects_wide_chars() {
        assert!(encode("✓", Encoding::Latin1).is_err());
    }

    #[test]
    fn line_endings_detect_and_normalize() {
        assert_eq!(
            normalize_line_endings("a\nb\n"),
            ("a\nb\n".into(), LineEnding::Lf)
        );
        assert_eq!(
            normalize_line_endings("a\r\nb\r\n"),
            ("a\nb\n".into(), LineEnding::Crlf)
        );
        assert_eq!(
            normalize_line_endings("a\rb\r"),
            ("a\nb\n".into(), LineEnding::Cr)
        );
        // Mixed: dominant wins, everything normalized.
        assert_eq!(
            normalize_line_endings("a\r\nb\r\nc\n"),
            ("a\nb\nc\n".into(), LineEnding::Crlf)
        );
        assert_eq!(
            normalize_line_endings("no newline"),
            ("no newline".into(), LineEnding::Lf)
        );
    }

    #[test]
    fn line_endings_apply() {
        assert_eq!(apply_line_ending("a\nb\n", LineEnding::Crlf), "a\r\nb\r\n");
        assert_eq!(apply_line_ending("a\nb\n", LineEnding::Cr), "a\rb\r");
    }
}
