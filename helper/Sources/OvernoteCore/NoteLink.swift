import Foundation

/// `overnote://note/<id>`, the link Overnote.app opens (docs/architecture.md section 8). The app registers the scheme
/// in its Info.plist (scripts/build-app.sh).
///
/// The editor page is served from the same scheme inside the web view, as `overnote://app/`, so only the `note` host
/// names a note.
public enum NoteLink {
    public static func noteId(in url: URL) -> String? {
        guard url.scheme?.lowercased() == "overnote", url.host?.lowercased() == "note" else { return nil }
        let id = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).uppercased()
        return id.utf8.count == 26 && id.utf8.allSatisfy(ULIDGenerator.alphabet.contains) ? id : nil
    }
}
