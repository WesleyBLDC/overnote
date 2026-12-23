import CoreGraphics
import Foundation
import Testing
@testable import OvernoteCore

// Unit tests are limited to logic end to end tests cannot reach cheaply (the testing policy in
// CONTRIBUTING.md): the fold rule, search and migrations, paging, trash purge, conflicts, panel
// placement and show rules, backup retention, and the security checks on file names, links, and asset paths. Everything else is covered by
// scripts/smoke-helper.sh, scripts/e2e-update.sh, and the extension's end to end tests against the
// real binary.

@Suite("Fold rule")
struct FoldTests {
    @Test func foldMatchesTheSharedGoldenCorpus() throws {
        // The same file the TypeScript core tests read, so a note is findable identically
        // from every client: packages/core/tests/fold-corpus.json. Walk up from this file
        // until the corpus is found, so moving this file within the repository (or adding a
        // folder level above it) cannot silently point the test at the wrong place.
        let corpus = try JSONDecoder().decode([FoldCase].self, from: Data(contentsOf: try Self.corpus("fold-corpus.json")))
        #expect(corpus.count >= 20)
        for entry in corpus {
            #expect(TextFolding.fold(entry.input) == entry.folded, "fold(\(entry.input))")
        }
    }

    private struct FoldCase: Decodable {
        let input: String
        let folded: String
    }

    @Test func wordCountMatchesTheSharedGoldenCorpus() throws {
        struct WordCase: Decodable {
            let input: String
            let words: Int
        }
        let corpus = try JSONDecoder().decode([WordCase].self, from: Data(contentsOf: try Self.corpus("word-corpus.json")))
        #expect(corpus.count >= 10)
        for entry in corpus {
            #expect(NoteText.wordCount(entry.input) == entry.words, "wordCount(\(entry.input))")
        }
    }

    /// A file in packages/core/tests, found by walking up from this file.
    static func corpus(_ name: String) throws -> URL {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while directory.path != "/" {
            let candidate = directory.appendingPathComponent("packages/core/tests/\(name)")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            directory = directory.deletingLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }

}

@Suite("Schema 2 search")
struct SearchIndexTests {
    /// Filtered pages through the trigram index equal the folded substring results, including
    /// the short terms the index cannot answer and so keep the LIKE scan, title matches first in
    /// browse, quotes inside a phrase, and wildcards and backslashes taken literally.
    @Test func indexedResultsEqualFoldedSubstringResults() throws {
        let f = try Fixture()
        let cafe = try f.make("Café Über\nthe body", title: "Café Über")
        let quix = try f.make("plain\na quixotic café paragraph", title: "plain")
        let pct = try f.make("Groceries 100%\nsnake_case stuff", title: "Groceries 100%")
        let emoji = try f.make("Mood 😀 today\nnotes", title: "Mood 😀 today")
        let cjk = try f.make("中文標題測試\nbody", title: "中文標題測試")
        let file = try f.make("ﬁle notes\nbody", title: "ﬁle notes")
        let quote = try f.make("Don't \"quote\" me\nback\\slash", title: "Don't \"quote\" me")
        try f.make("unrelated\nnothing here", title: "unrelated")
        #expect(try f.browseIds(filter: "CAFÉ") == [cafe.id, quix.id])  // title match first
        #expect(try f.listIds(filter: "cafe") == [quix.id, cafe.id])
        #expect(try f.browseIds(filter: "quixotic") == [quix.id])
        #expect(try f.browseIds(filter: "100%") == [pct.id])
        #expect(try f.browseIds(filter: "%") == [pct.id])
        #expect(try f.browseIds(filter: "snake_case") == [pct.id])
        #expect(try f.browseIds(filter: "_") == [pct.id])
        #expect(try f.browseIds(filter: "😀") == [emoji.id])
        #expect(try f.browseIds(filter: "中文標") == [cjk.id])
        #expect(try f.browseIds(filter: "中文") == [cjk.id])
        #expect(try f.browseIds(filter: "ﬁl") == [file.id])
        #expect(try f.browseIds(filter: "\"quote\"") == [quote.id])
        #expect(try f.browseIds(filter: "\\") == [quote.id])
        #expect(try f.browseIds(filter: "xyzzy").isEmpty)
        #expect(try f.listIds(filter: "  \n").count == 8)
    }

    @Test func theIndexFollowsEveryWrite() throws {
        let f = try Fixture()
        #expect(try f.repository.schemaVersion() == Migrations.latestVersion)
        let note = try f.make("alpha bravo\nbody")
        #expect(try Self.indexedIds(f, "bravo") == [note.id])
        #expect(try f.browseIds(filter: "bravo") == [note.id])
        _ = try f.repository.update(note.id, NotePatch(rawContent: "{}", markdown: "charlie", text: "charlie", title: "charlie"))
        #expect(try Self.indexedIds(f, "bravo").isEmpty)
        #expect(try Self.indexedIds(f, "charlie") == [note.id])
        #expect(try f.browseIds(filter: "bravo").isEmpty)
        #expect(try f.browseIds(filter: "charlie") == [note.id])
        let gone = try f.make("delta gone")
        try f.repository.delete(gone.id)
        try f.repository.permanentlyDelete(gone.id)
        #expect(try Self.indexedIds(f, "delta").isEmpty)
        try f.repository.delete(note.id)
        #expect(try f.browseIds(filter: "charlie").isEmpty)
        _ = try f.repository.recover(note.id)
        let copy = try f.repository.duplicate(note.id)
        #expect(try Self.indexedIds(f, "charlie").sorted() == [note.id, copy.id].sorted())
        #expect(try f.browseIds(filter: "charlie").count == 2)
        // After every write the pages still read the index, not a LIKE scan it fell back to.
        try Self.removeFromIndex(f, id: copy.id)
        #expect(try f.browseIds(filter: "charlie") == [note.id])
    }

    /// The ids notes_fts itself holds for a folded term, read on a separate connection.
    private static func indexedIds(_ f: Fixture, _ term: String) throws -> [String] {
        let check = try SQLiteDatabase(path: f.directory.file("notes.sqlite"), readOnly: true)
        defer { check.close() }
        return try check.query("SELECT id FROM notes_fts WHERE notes_fts MATCH ? ORDER BY id", [.text(TextFolding.ftsPhrase(for: term) ?? "")]) { $0.text(0) }
    }

    private static func removeFromIndex(_ f: Fixture, id: String) throws {
        let side = try SQLiteDatabase(path: f.directory.file("notes.sqlite"))
        defer { side.close() }
        #expect(try side.run("DELETE FROM notes_fts WHERE id = ?", [.text(id)]) == 1)
    }

    /// A version 1 database gains the index, the paging indexes, and the word counts, and its
    /// notes stay findable.
    @Test func versionOneMigratesAndStaysFindable() throws {
        let directory = TempDirectory()
        let path = directory.file("notes.sqlite")
        let db = try SQLiteDatabase(path: path)
        try Migrations.migrate(db, upTo: 1)
        try Self.insertRaw(db, id: "01HF7YAT000000000000000001", text: "Café old\nquixotic body")
        db.close()
        let repository = try NotesRepository(path: path, clock: TestClock().function)
        #expect(try repository.schemaVersion() == 3)
        #expect(try repository.browse(filter: "quixotic").items.map(\.id) == ["01HF7YAT000000000000000001"])
        #expect(try repository.browse().items.map(\.wordCount) == [4])
        #expect(try repository.list(filter: "CAFÉ").items.map(\.id) == ["01HF7YAT000000000000000001"])
        let check = try SQLiteDatabase(path: path, readOnly: true)
        let objects = try check.query(
            "SELECT name FROM sqlite_master WHERE name = 'notes_fts' OR name LIKE 'notes\\_%\\_page' ESCAPE '\\' ORDER BY name"
        ) { $0.text(0) }
        #expect(
            objects == [
                "notes_created_page", "notes_fts", "notes_length_page", "notes_list_page", "notes_modified_page",
                "notes_opened_page", "notes_title_page",
            ])
    }

    /// A schema 1 backup whose upgrade fails (here a foreign plain table already owns the
    /// `notes_fts` name) is refused before the live database is replaced, so listing the
    /// notes that were already there keeps working without a restart.
    @Test func restoringAnUnmigratableSchemaOneBackupLeavesTheLiveDatabaseWorking() throws {
        let f = try Fixture()
        let kept = try f.make("kept original")
        let backup = f.directory.file("schema1.sqlite")
        let source = try SQLiteDatabase(path: backup)
        try Migrations.migrate(source, upTo: 1)
        try Self.insertRaw(source, id: "01HF7YAT000000000000000009", text: "restored note")
        try source.execute("CREATE TABLE notes_fts (id TEXT, title_fold TEXT, text_fold TEXT)")
        source.close()
        #expect(throws: (any Error).self) { try f.repository.restore(from: backup) }
        #expect(try f.repository.schemaVersion() == Migrations.latestVersion)
        #expect(try f.listIds() == [kept.id])
        #expect(try f.browseIds(filter: "kept") == [kept.id])
    }

    private static func insertRaw(_ db: SQLiteDatabase, id: String, text: String) throws {
        let title = String(text.split(separator: "\n").first ?? "")
        try db.run(
            """
            INSERT INTO notes (id, title, text, markdown, raw_content, title_fold, text_fold, pinned,
                               created_at, updated_at, deleted_at, last_accessed_at, caret_position)
            VALUES (?, ?, ?, ?, '{}', ?, ?, NULL, 1000, 1000, NULL, 1000, 0)
            """,
            [.text(id), .text(title), .text(text), .text(text), .text(TextFolding.fold(title)), .text(TextFolding.fold(text))])
    }
}

@Suite("Ordering and cursors")
struct OrderingTests {

    @Test(arguments: ["list", "browse"])
    func pagingCoversEveryRowOnceAcrossThePinBoundary(kind: String) throws {
        let f = try Fixture()
        let notes = try (0..<5).map { try f.make("note \($0)") }
        _ = try f.repository.pin(notes[3].id)
        _ = try f.repository.pin(notes[1].id)
        // Equal lastAccessedAt for two notes exercises the id tie break.
        try f.repository.touchAccessed(notes[0].id)
        try f.repository.touchAccessed(notes[2].id)
        func fetch(_ cursor: String?) throws -> NotePage {
            kind == "list" ? try f.repository.list(limit: 2, cursor: cursor) : try f.repository.browse(limit: 2, cursor: cursor)
        }
        var pages: [[String]] = []
        var cursor: String?
        repeat {
            let page = try fetch(cursor)
            pages.append(page.items.map(\.id))
            cursor = page.nextCursor
        } while cursor != nil && pages.count < 10
        let all = kind == "list" ? try f.listIds() : try f.browseIds()
        #expect(pages.count == 3)
        #expect(pages.flatMap { $0 } == all)
        #expect(Array(all.prefix(2)) == [notes[3].id, notes[1].id])
    }
}


@Suite("Trash purge")
struct PurgeTests {
    @Test func purgeRemovesOnlyNotesStrictlyOlderThanSixtyDays() throws {
        let f = try Fixture()
        let old = try f.make("old")
        let edge = try f.make("edge")
        let live = try f.make("live")
        let day: Millis = 24 * 60 * 60 * 1000
        let start = f.clock.now
        try f.repository.delete(old.id)
        f.clock.now = start + 1000
        try f.repository.delete(edge.id)
        // Exactly 60 days after `edge` was deleted: not strictly older, so it stays.
        f.clock.now = start + 1000 + 60 * day
        #expect(try f.repository.purgeExpiredTrash() == [old.id])
        f.clock.advance(1)
        #expect(try f.repository.purgeExpiredTrash() == [edge.id])
        #expect(try f.repository.get(live.id).id == live.id)
    }
}

@Suite("Panel frame")
struct PanelFrameTests {
    /// A 1440 x 900 display whose menu bar takes the top 24 pt.
    let visible = CGRect(x: 0, y: 0, width: 1440, height: 876)
    let key = "display@1440x900"

    /// Tiling or a window manager puts the panel flush left at half width and full height: the
    /// helper keeps that frame, and the next show opens it exactly there again.
    @Test func aTiledFrameIsStoredAndPlacedBackExactly() {
        let tiled = CGRect(x: visible.minX, y: visible.minY, width: visible.width / 2, height: visible.height)
        #expect(PanelGeometry.keepOnScreen(tiled, visible: visible, minimum: PanelSizing.floorSize) == tiled)
        let stored = PanelGeometry.recording(tiled, displayKey: key, in: nil, autoSize: false, temporary: false)
        #expect(stored == PanelFrame(x: 0, y: 876, width: 720, height: 876, displays: [key: PanelPoint(x: 0, y: 876)]))
        let placed = PanelGeometry.placement(
            stored: stored, displayKey: key, visible: visible, width: CGFloat(stored.width),
            height: CGFloat(stored.height ?? 0), minimum: PanelSizing.floorSize)
        #expect(placed == tiled)
        // A move to another display remembers both, and the legacy point follows the last move.
        let other = CGRect(x: 1500, y: 100, width: 720, height: 876)
        let moved = PanelGeometry.recording(other, displayKey: "second", in: stored, autoSize: false, temporary: false)
        #expect(moved.displays == [key: PanelPoint(x: 0, y: 876), "second": PanelPoint(x: 1500, y: 976)])
        #expect(moved.x == 1500 && moved.y == 976)
    }
}

@Suite("Panel placement")
struct PanelPlacementTests {
    let minimum = PanelSizing.floorSize

    /// Fill is the visible frame; left and right meet exactly, the left half taking the odd
    /// point; center keeps the size, clamped to the minimum and the display.
    @Test func placementsPartitionTheVisibleFrameByWholePoints() {
        let visible = CGRect(x: 0, y: 0, width: 1441, height: 876)
        let current = CGSize(width: 640, height: 560)
        #expect(PanelGeometry.placed(.fill, current: current, visible: visible, minimum: minimum) == visible)
        let left = PanelGeometry.placed(.left, current: current, visible: visible, minimum: minimum)
        let right = PanelGeometry.placed(.right, current: current, visible: visible, minimum: minimum)
        #expect(left == CGRect(x: 0, y: 0, width: 721, height: 876))
        #expect(right == CGRect(x: 721, y: 0, width: 720, height: 876))
        #expect(left.maxX == right.minX && right.maxX == visible.maxX)
        // A second display left of the primary, with a fractional edge from scaling.
        let second = CGRect(x: -1280, y: 100, width: 1280.5, height: 775.5)
        let half = PanelGeometry.placed(.left, current: current, visible: second, minimum: minimum)
        #expect(half == CGRect(x: -1280, y: 100, width: 640, height: 775))
        #expect(PanelGeometry.placed(.right, current: current, visible: second, minimum: minimum).minX == half.maxX)
        #expect(
            PanelGeometry.placed(.center, current: current, visible: visible, minimum: minimum)
                == CGRect(x: 400, y: 158, width: 640, height: 560))
        // The zoomed minimum wins over a smaller panel, the display over a larger one.
        let zoomed = CGSize(width: 747, height: 278)
        #expect(
            PanelGeometry.placed(.center, current: CGSize(width: 300, height: 100), visible: visible, minimum: zoomed).size
                == zoomed)
        #expect(
            PanelGeometry.placed(.center, current: CGSize(width: 3000, height: 2000), visible: visible, minimum: minimum)
                == visible)
        // A half narrower than the minimum grows to it from its own screen edge.
        let narrow = CGRect(x: 0, y: 0, width: 800, height: 600)
        #expect(PanelGeometry.placed(.right, current: current, visible: narrow, minimum: minimum).minX == 395)
        // A visible frame with a fractional top edge is placed inside the whole point frame
        // below that top: no placed frame may cross the fractional maxY.
        let fractional = CGRect(x: -10.4, y: 100.4, width: 1280.5, height: 775.5)
        #expect(PanelGeometry.placed(.fill, current: current, visible: fractional, minimum: minimum) == CGRect(x: -10, y: 101, width: 1280, height: 774))
        for placement in PanelPlacement.allCases {
            #expect(PanelGeometry.placed(placement, current: current, visible: fractional, minimum: minimum).maxY <= fractional.maxY)
        }
    }

    /// A placement is stored with the display's point, runs again for that display at another
    /// resolution (matched by uuid), and any later recording that is not the helper's own clears it.
    @Test func aStoredPlacementFollowsTheDisplayUntilThePersonMovesThePanel() {
        let key = "UUID-A@1440x900"
        let placed = CGRect(x: 0, y: 0, width: 720, height: 876)
        let stored = PanelGeometry.placing(
            .left, frame: placed, displayKey: key, in: PanelFrame(x: 5, y: 6, width: 640, displays: ["UUID-B@800x600": PanelPoint(x: 1, y: 2)]),
            autoSize: false, temporary: false)
        #expect(stored.displays[key] == PanelPoint(x: 0, y: 876, width: 720, height: 876, placement: .left))
        #expect(stored.displays["UUID-B@800x600"] == PanelPoint(x: 1, y: 2))
        #expect(stored.width == 720 && stored.height == 876)
        #expect(PanelGeometry.storedPlacement(in: stored, displayKey: key) == .left)
        #expect(PanelGeometry.storedPlacement(in: stored, displayKey: "UUID-A@1920x1080") == .left)
        #expect(PanelGeometry.storedPlacement(in: stored, displayKey: "UUID-B@1024x768") == nil)
        // The helper's own move or resize (auto height, a hide) keeps the placement.
        let kept = PanelGeometry.recording(placed, displayKey: key, in: stored, autoSize: false, temporary: false, keepsPlacement: true)
        #expect(kept.displays[key]?.placement == .left)
        // The person's drag or resize keeps the frame and clears the placement.
        let moved = placed.offsetBy(dx: 30, dy: -40)
        let cleared = PanelGeometry.recording(moved, displayKey: key, in: stored, autoSize: false, temporary: false)
        #expect(cleared.displays[key] == PanelPoint(x: 30, y: 836))
        #expect(PanelGeometry.storedPlacement(in: cleared, displayKey: key) == nil)
        // The exact key wins: once cleared at this resolution, the old one never runs again.
        var mixed = cleared
        mixed.displays["UUID-A@1920x1080"] = PanelPoint(x: 0, y: 1050, width: 960, height: 1050, placement: .fill)
        #expect(PanelGeometry.storedPlacement(in: mixed, displayKey: key) == nil)
        // A hide after the display changed resolution while the panel stayed open records under a
        // new key for the same display uuid, and the placement carries over to it.
        let hidden = PanelGeometry.recording(
            placed, displayKey: "UUID-A@1680x1050", in: stored, autoSize: false, temporary: false, keepsPlacement: true)
        #expect(PanelGeometry.storedPlacement(in: hidden, displayKey: "UUID-A@1680x1050") == .left)
    }
}

@Suite("Update conflict")
struct UpdateConflictTests {
    @Test func staleExpectedUpdatedAtWritesNothingAndUpdatedAtAlwaysMoves() throws {
        let f = try Fixture()
        let note = try f.make("one")
        // Same millisecond: updatedAt still moves, so the next expectation can detect it.
        let first = try f.repository.update(note.id, NotePatch(text: "two", expectedUpdatedAt: note.updatedAt))
        #expect(first.note.updatedAt == note.updatedAt + 1)
        let stale = try f.repository.update(note.id, NotePatch(text: "three", expectedUpdatedAt: note.updatedAt))
        #expect(stale == .conflict(first.note))
        #expect(stale.json["status"] == "conflict")
        #expect(try f.repository.get(note.id).content.text == "two")
    }
}


@Suite("Panel size")
struct PanelSizeTests {

    @Test func savedFramesGrowToTheMinimumAndStayOnTheDisplay() {
        let minimum = CGSize(width: 405, height: 197)
        let display = CGSize(width: 1512, height: 944)
        // A frame saved by an older build, at its old 396 x 128 minimum.
        #expect(PanelSizing.clamped(CGSize(width: 396, height: 128), minimum: minimum, available: display) == minimum)
        #expect(
            PanelSizing.clamped(CGSize(width: 640, height: 560), minimum: minimum, available: display)
                == CGSize(width: 640, height: 560))
        #expect(
            PanelSizing.clamped(CGSize(width: 3000, height: 100), minimum: minimum, available: display)
                == CGSize(width: 1512, height: 197))
    }
}

@Suite("Panel show and height")
struct PanelStateTests {
    /// The height rule order: a temporary growth, then the content (auto-sizing on), then the
    /// stored height, then the note's own; a temporary growth only grows, keeps the height from
    /// before its first step, and the next normal report ends it and hands that height back.
    @Test func heightModeTargetsAndRestores() {
        func target(_ mode: PanelHeightState, autoSize: Bool, stored: CGFloat? = nil) -> CGFloat {
            mode.target(
                autoSize: autoSize, storedHeight: stored, current: 400, beforeFirstReport: 560, minimum: 197, zoom: 1,
                available: 876)
        }
        var mode = PanelHeightState()
        #expect(target(mode, autoSize: true) == 560)
        #expect(target(mode, autoSize: false, stored: 500) == 500)
        #expect(target(mode, autoSize: false) == 400)
        mode.report(content: 120.4)
        #expect(target(mode, autoSize: true) == 197)
        let grows = [(401, 400), (600, 400), (700, 600)].map { wanted, current in
            mode.growTemporarily(to: CGFloat(wanted), current: CGFloat(current), tolerance: 2)
        }
        #expect(grows == [false, true, true])
        #expect(mode.temporary == PanelHeightState.Temporary(height: 700, before: 400))
        #expect(target(mode, autoSize: false, stored: 500) == 700)
        #expect(target(mode, autoSize: true) == 700)
        let restored = [mode.report(content: 300), mode.report(content: 300)]
        #expect(restored == [400, nil])
        #expect(!mode.isTemporary && mode.content == 300)
    }

    /// A show waits only for a panel off screen with auto-sizing on, an editor, and no height
    /// known; a waiting show completes on a normal report, a placement, the timeout, or
    /// auto-sizing going off, and nothing completes a show that is not waiting.
    @Test func pendingShowRules() {
        let waiting = PanelShowState(visible: false, awaitingFirstReport: true)
        #expect(waiting == .awaitingFirstReport)
        #expect(PanelShowState.hidden.showWaits(autoSize: true, knowsHeight: false, hasEditor: true))
        #expect(!PanelShowState.visible.showWaits(autoSize: true, knowsHeight: false, hasEditor: true))
        #expect(!PanelShowState.hidden.showWaits(autoSize: false, knowsHeight: false, hasEditor: true))
        #expect(!PanelShowState.hidden.showWaits(autoSize: true, knowsHeight: true, hasEditor: true))
        #expect(!PanelShowState.hidden.showWaits(autoSize: true, knowsHeight: false, hasEditor: false))
        #expect(waiting.completesShow(on: .heightReport(temporary: false)))
        #expect(!waiting.completesShow(on: .heightReport(temporary: true)))
        #expect(waiting.completesShow(on: .placed))
        #expect(waiting.completesShow(on: .timedOut))
        #expect(waiting.completesShow(on: .settingsChanged(autoSize: false)))
        #expect(!waiting.completesShow(on: .settingsChanged(autoSize: true)))
        #expect(!PanelShowState.hidden.completesShow(on: .placed))
        #expect(!PanelShowState.visible.completesShow(on: .heightReport(temporary: false)))
    }
}

@Suite("RPC framing")
struct FramingTests {

    @Test(arguments: [
        ("Shopping list.md", "Shopping list.md"),
        ("../../etc/passwd", "Untitled....etcpasswd"),
        ("a/b\\c:d.md", "abcd.md"),
        ("tab\tand\nnewline.txt", "tabandnewline.txt"),
        (".md", "Untitled.md"),
        ("", "Untitled"),
        ("\u{7}\u{1B}", "Untitled"),
    ])
    func saveAsNamesAreSanitized(input: String, expected: String) {
        #expect(FileNameSanitizer.sanitize(input) == expected)
    }

    @Test(arguments: [
        ("https://example.com/a?b=1", true),
        ("http://localhost:3000", true),
        ("mailto:someone@example.com", true),
        ("raycast://extensions/raycast/notes", true),
        ("file:///etc/passwd", false),
        ("javascript:alert(1)", false),
        ("overnote://app/index.html", false),
        ("https://", false),
        ("not a url", false),
    ])
    func openURLAllowsOnlyWebMailAndRaycastLinks(url: String, allowed: Bool) {
        #expect((LinkPolicy.openableURL(url) != nil) == allowed)
    }

    @Test func editorAssetsNeverEscapeTheEditorDirectory() throws {
        let directory = TempDirectory()
        let editor = directory.file("editor")
        try FileManager.default.createDirectory(atPath: editor + "/assets", withIntermediateDirectories: true)
        try "<html>".write(toFile: editor + "/index.html", atomically: true, encoding: .utf8)
        try "x".write(toFile: editor + "/assets/app.js", atomically: true, encoding: .utf8)
        try "secret".write(toFile: directory.file("secret.txt"), atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(atPath: editor + "/link.txt", withDestinationPath: directory.file("secret.txt"))
        let assets = EditorAssets(directory: editor)
        func file(_ text: String) throws -> String? { assets.file(for: try #require(URL(string: text)))?.lastPathComponent }

        #expect(try file("overnote://app/") == "index.html")
        #expect(try file("overnote://app/assets/app.js") == "app.js")
        #expect(try file("overnote://app/../secret.txt") == nil)
        #expect(try file("overnote://app/%2E%2E/secret.txt") == nil)
        #expect(try file("overnote://app/assets/..%2F..%2Fsecret.txt") == nil)
        #expect(try file("overnote://app/link.txt") == nil)
        #expect(try file("overnote://other/index.html") == nil)
    }
}

@Suite("Backups")
struct BackupTests {
    let day: Millis = 24 * 60 * 60 * 1000

    @Test func retentionKeepsTheLatestTenAndTheNewestOfEachOfTheLastFourIsoWeeks() throws {
        // Thursday 2026-10-15 12:00 UTC (ISO week 42).
        let now: Millis = 1_792_065_600_000
        // Three a day for the last 40 days, newest first: 120 backups.
        let backups = (0..<120).map { index -> (name: String, createdAt: Millis) in
            let createdAt = now - Millis(index) * (day / 3)
            return (BackupName.make(createdAt: createdAt, version: "1.0.0", reason: .daily), createdAt)
        }
        let kept = BackupRetention.kept(backups, now: now)
        let latest = Set(backups.prefix(10).map(\.name))
        #expect(latest.isSubset(of: kept))
        // The latest ten reach back to Monday 12:00 of week 42, so the weekly rule adds the newest
        // backup of weeks 41, 40, and 39: the Sundays 2026-10-11, 10-04, and 09-27 at 20:00.
        let weekly = kept.subtracting(latest).sorted()
        #expect(weekly == [1_791_748_800_000, 1_791_144_000_000, 1_790_539_200_000].map {
            BackupName.make(createdAt: $0, version: "1.0.0", reason: .daily)
        }.sorted())
        #expect(kept.count == 13)
        // Fewer than ten backups are all kept, however old.
        let few = [(name: "a", createdAt: now - 400 * day), (name: "b", createdAt: now)]
        #expect(BackupRetention.kept(few, now: now) == ["a", "b"])
    }

    @Test func restoringTheOldestKeptBackupIsNotPrunedByThePreRestoreBackup() throws {
        let fixture = try Fixture()
        try fixture.make("Kept")
        let folder = fixture.directory.file("backups")
        let store = BackupStore(directory: folder, clock: fixture.clock.function)
        // Ten backups on one day: the oldest is kept only as one of the latest ten, so the
        // pre-restore backup pushes it out of the retention policy.
        for _ in 0..<10 {
            fixture.clock.advance(1000)
            _ = try store.create(reason: .manual) { try fixture.repository.backup(to: $0) }
        }
        let oldest = try #require(try store.list().last)
        fixture.clock.advance(1000)
        let outcome = try store.restore(
            oldest.path, write: { try fixture.repository.backup(to: $0) },
            restore: { try fixture.repository.restore(from: $0) })
        #expect(outcome.restored.name == oldest.name)
        #expect(outcome.preRestore.reason == .preRestore)
        #expect(outcome.result.count == 1)
        // Pruning runs once the restore is done.
        #expect(try store.list().count == 10)
        #expect(!FileManager.default.fileExists(atPath: oldest.path))
    }
}

@Suite("App mode")
struct AppModeTests {
    private let bundle = LaunchContext(
        bundleIdentifier: AppMode.bundleIdentifier, resourcePath: "/Applications/Overnote.app/Contents/Resources",
        home: "/Users/someone", uid: 501)
    private let bare = LaunchContext(bundleIdentifier: nil, resourcePath: nil, home: "/Users/someone", uid: 501)

    @Test func theLegacyDatabaseMovesOnlyIntoASharedDatabaseWithNoNoteAtAll() {
        // holdsNotes: nil means the database cannot be read.
        func decide(shared: Bool?, legacy: Bool?, legacyDir: String? = "/legacy") -> LegacyMigration.Decision {
            var files: Set<String> = []
            if shared != nil { files.insert("/shared/notes.sqlite") }
            if legacy != nil { files.insert("/legacy/notes.sqlite") }
            let notes: [String: Bool?] = ["/shared/notes.sqlite": shared, "/legacy/notes.sqlite": legacy]
            return LegacyMigration.decide(
                supportDir: "/shared", legacySupportDir: legacyDir, fileExists: files.contains,
                holdsNotes: { notes[$0] ?? nil })
        }
        // No shared database yet: the file is copied before the database opens.
        #expect(decide(shared: nil, legacy: true) == .copy(from: "/legacy/notes.sqlite"))
        #expect(decide(shared: nil, legacy: nil) == .nothingToCopy)
        // An empty shared database (Overnote.app started first) takes a legacy one with notes.
        #expect(decide(shared: false, legacy: true) == .importInto(from: "/legacy/notes.sqlite"))
        #expect(decide(shared: false, legacy: false) == .nothingToCopy)
        #expect(decide(shared: false, legacy: nil) == .nothingToCopy)
        // A shared database with any note, or one that cannot be read, is never touched.
        #expect(decide(shared: true, legacy: true) == .alreadyMigrated)
        let unreadable = LegacyMigration.decide(
            supportDir: "/shared", legacySupportDir: "/legacy", fileExists: { _ in true },
            holdsNotes: { $0.hasPrefix("/legacy") ? true : nil })
        #expect(unreadable == .alreadyMigrated)
        #expect(decide(shared: false, legacy: true, legacyDir: nil) == .noLegacyFolder)
        #expect(decide(shared: false, legacy: true, legacyDir: "/shared/") == .noLegacyFolder)
    }
}
