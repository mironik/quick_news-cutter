use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde_json::Value;

use crate::project::db::{
    open_project, project_display_name, project_settings_snapshot, ProjectPaths,
};

use super::db::load_state;

pub struct QStoryXmlExport {
    pub filename: String,
    pub xml: String,
}

#[derive(Clone)]
struct Rate {
    fps: f64,
    timebase: i64,
    ntsc: bool,
}

#[derive(Clone)]
struct MediaAsset {
    name: String,
    path: PathBuf,
    duration_sec: f64,
    fps: f64,
}

#[derive(Clone)]
struct TimelineItem {
    id: String,
    clip_id: String,
    name: String,
    start: i64,
    end: i64,
    source_in: i64,
    source_out: i64,
    source_rate: Rate,
}

struct ExportSettings {
    sequence_name: String,
    sequence_rate: Rate,
    width: i64,
    height: i64,
    field_dominance: String,
    audio_channels: i64,
    sample_rate: i64,
}

pub fn export_qstory_xml(
    paths: &ProjectPaths,
    project_id: &str,
) -> Result<QStoryXmlExport, String> {
    let project_id = project_id.trim();
    let state = load_state(paths, project_id)?;
    let parts = state
        .get("parts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if parts.is_empty() {
        return Err("QStory nema segmenata za XML export.".into());
    }

    let settings = export_settings(paths, project_id, &parts);
    let covers = state
        .get("covers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let virtual_shots = state
        .get("virtual_shots")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let assets = load_assets(paths, project_id, &parts, &covers)?;
    let shot_fps: HashMap<String, f64> = virtual_shots
        .iter()
        .filter_map(|shot| {
            Some((
                text(shot, "shot_id"),
                positive_f64(shot, "fps").unwrap_or(25.0),
            ))
        })
        .filter(|(id, _)| !id.is_empty())
        .collect();

    let mut main_items = Vec::new();
    let mut timeline_cursor = 0_i64;
    for (index, part) in parts.iter().enumerate() {
        let part_id = text(part, "part_id");
        let clip_id = text(part, "clip_id");
        if clip_id.is_empty() {
            return Err(format!(
                "QStory segment '{}' nema izvorni klip.",
                if part_id.is_empty() {
                    index.to_string()
                } else {
                    part_id
                }
            ));
        }
        let asset = assets
            .get(&clip_id)
            .ok_or_else(|| format!("Medijska putanja nije pronađena za klip '{clip_id}'."))?;
        let source_fps = positive_f64(part, "fps").unwrap_or(asset.fps);
        let source_rate = normalize_rate(source_fps);
        let source_in = frame_value(part, "in_frame")
            .unwrap_or_else(|| seconds_to_frames(number(part, "in_seconds"), source_rate.fps));
        let mut source_out = frame_value(part, "out_frame")
            .unwrap_or_else(|| seconds_to_frames(number(part, "out_seconds"), source_rate.fps));
        if source_out <= source_in {
            return Err(format!("Neispravan IN/OUT za QStory segment '{part_id}'."));
        }
        let duration_sec = (source_out - source_in) as f64 / source_rate.fps;
        let sequence_frames = seconds_to_frames(duration_sec, settings.sequence_rate.fps).max(1);
        source_out = source_in
            + seconds_to_frames(
                sequence_frames as f64 / settings.sequence_rate.fps,
                source_rate.fps,
            )
            .max(1);
        let start = timeline_cursor;
        let end = start + sequence_frames;
        timeline_cursor = end;
        let title = first_non_empty(&[text(part, "title"), asset.name.clone(), clip_id.clone()]);
        main_items.push(TimelineItem {
            id: format!("v1-{}", index + 1),
            clip_id,
            name: title,
            start,
            end,
            source_in,
            source_out,
            source_rate,
        });
    }

    let mut cover_items = Vec::new();
    for (index, cover) in covers.iter().enumerate() {
        let clip_id = text(cover, "clip_id");
        if clip_id.is_empty() {
            continue;
        }
        let asset = assets.get(&clip_id).ok_or_else(|| {
            format!("Medijska putanja nije pronađena za pokrivalicu '{clip_id}'.")
        })?;
        let virtual_shot_id = text(cover, "virtual_shot_id");
        let source_fps = shot_fps
            .get(&virtual_shot_id)
            .copied()
            .filter(|fps| *fps > 0.0)
            .unwrap_or(asset.fps);
        let source_rate = normalize_rate(source_fps);
        let source_in_sec = number(cover, "in_seconds");
        let source_out_sec = number(cover, "out_seconds");
        let source_in = seconds_to_frames(source_in_sec, source_rate.fps);
        let source_available =
            seconds_to_frames((source_out_sec - source_in_sec).max(0.0), source_rate.fps);
        if source_available <= 0 {
            continue;
        }
        let start = seconds_to_frames(
            number(cover, "timeline_start_sec"),
            settings.sequence_rate.fps,
        )
        .max(0);
        let requested_end = seconds_to_frames(
            number(cover, "timeline_end_sec"),
            settings.sequence_rate.fps,
        )
        .max(start + 1);
        let available_sequence_frames = seconds_to_frames(
            source_available as f64 / source_rate.fps,
            settings.sequence_rate.fps,
        )
        .max(1);
        let end = requested_end.min(start + available_sequence_frames);
        let used_source_frames = seconds_to_frames(
            (end - start) as f64 / settings.sequence_rate.fps,
            source_rate.fps,
        )
        .max(1);
        cover_items.push(TimelineItem {
            id: format!("v2-{}", index + 1),
            clip_id: clip_id.clone(),
            name: first_non_empty(&[text(cover, "title"), asset.name.clone(), clip_id]),
            start,
            end,
            source_in,
            source_out: source_in + used_source_frames.min(source_available),
            source_rate,
        });
    }

    let markers = state
        .get("markers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let xml = render_xmeml(
        &settings,
        &assets,
        &main_items,
        &cover_items,
        &markers,
        timeline_cursor,
    )?;
    Ok(QStoryXmlExport {
        filename: format!("QStory_{}.xml", safe_filename(&settings.sequence_name)),
        xml,
    })
}

fn export_settings(paths: &ProjectPaths, project_id: &str, parts: &[Value]) -> ExportSettings {
    let snapshot = project_settings_snapshot(paths, project_id).unwrap_or_default();
    let settings = snapshot.get("settings").unwrap_or(&Value::Null);
    let video = settings.get("video").unwrap_or(&Value::Null);
    let audio = settings.get("audio").unwrap_or(&Value::Null);
    let first_part_fps = parts
        .first()
        .and_then(|part| positive_f64(part, "fps"))
        .unwrap_or(25.0);
    let fps = video
        .get("fps")
        .and_then(value_as_f64)
        .filter(|value| *value > 0.0)
        .unwrap_or(first_part_fps);
    let field_order = video
        .get("field_order")
        .and_then(Value::as_str)
        .unwrap_or("progressive");
    let field_dominance = match field_order {
        "upper_first" | "upper" => "upper",
        "lower_first" | "lower" => "lower",
        _ => "none",
    };
    ExportSettings {
        sequence_name: project_display_name(paths, project_id),
        sequence_rate: normalize_rate(fps),
        width: video.get("width").and_then(value_as_i64).unwrap_or(1920),
        height: video.get("height").and_then(value_as_i64).unwrap_or(1080),
        field_dominance: field_dominance.into(),
        audio_channels: audio
            .get("channels")
            .and_then(value_as_i64)
            .unwrap_or(2)
            .clamp(1, 2),
        sample_rate: audio
            .get("sample_rate")
            .and_then(value_as_i64)
            .unwrap_or(48_000),
    }
}

fn load_assets(
    paths: &ProjectPaths,
    project_id: &str,
    parts: &[Value],
    covers: &[Value],
) -> Result<HashMap<String, MediaAsset>, String> {
    let mut wanted = HashSet::new();
    for item in parts.iter().chain(covers.iter()) {
        let clip_id = text(item, "clip_id");
        if !clip_id.is_empty() {
            wanted.insert(clip_id);
        }
    }
    let conn = open_project(paths, project_id).map_err(|error| error.to_string())?;
    let mut out = HashMap::new();
    for clip_id in wanted {
        let mut stmt = conn
            .prepare(
                "SELECT name, duration_sec, fps, original_path, source_path
                 FROM ingest_assets
                 WHERE clip_id = ?1
                 ORDER BY CASE WHEN import_status = 'imported' THEN 0 ELSE 1 END, source_id
                 LIMIT 1",
            )
            .map_err(|error| error.to_string())?;
        let row = stmt
            .query_row(params![clip_id], |row| {
                Ok((
                    row.get::<_, String>(0).unwrap_or_default(),
                    row.get::<_, f64>(1).unwrap_or(0.0),
                    row.get::<_, f64>(2).unwrap_or(0.0),
                    row.get::<_, String>(3).unwrap_or_default(),
                    row.get::<_, String>(4).unwrap_or_default(),
                ))
            })
            .map_err(|_| format!("Klip '{clip_id}' nije pronađen u projektnoj bazi."))?;
        let path = [&row.3, &row.4]
            .iter()
            .map(|value| value.trim())
            .find(|value| !value.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| {
                format!("Izvorni master za klip '{clip_id}' nije zapisan u projektnoj bazi.")
            })?;
        let fps = if row.2.is_finite() && row.2 > 0.0 {
            row.2
        } else {
            25.0
        };
        out.insert(
            clip_id.clone(),
            MediaAsset {
                name: first_non_empty(&[
                    row.0,
                    path.file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or(&clip_id)
                        .to_string(),
                    clip_id,
                ]),
                path,
                duration_sec: row.1.max(0.0),
                fps,
            },
        );
    }
    Ok(out)
}

fn render_xmeml(
    settings: &ExportSettings,
    assets: &HashMap<String, MediaAsset>,
    main_items: &[TimelineItem],
    cover_items: &[TimelineItem],
    markers: &[Value],
    sequence_duration: i64,
) -> Result<String, String> {
    let mut file_ids = HashMap::new();
    for (index, clip_id) in main_items
        .iter()
        .chain(cover_items.iter())
        .map(|item| item.clip_id.as_str())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .enumerate()
    {
        file_ids.insert(clip_id.to_string(), format!("file-{}", index + 1));
    }
    let mut defined_files = HashSet::new();
    let mut xml = String::with_capacity(32_768);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<!DOCTYPE xmeml>\n<xmeml version=\"5\">\n");
    xml.push_str("  <sequence id=\"qstory-sequence\">\n");
    element(&mut xml, 4, "name", &settings.sequence_name);
    number_element(&mut xml, 4, "duration", sequence_duration);
    push_rate(&mut xml, 4, &settings.sequence_rate);
    xml.push_str("    <timecode>\n");
    push_rate(&mut xml, 6, &settings.sequence_rate);
    number_element(&mut xml, 6, "frame", 0);
    element(&mut xml, 6, "string", "00:00:00:00");
    element(&mut xml, 6, "displayformat", "NDF");
    xml.push_str("    </timecode>\n");
    for marker in markers {
        if text(marker, "marker_role") != "manual" {
            continue;
        }
        let frame = seconds_to_frames(number(marker, "timeline_sec"), settings.sequence_rate.fps)
            .clamp(0, sequence_duration);
        xml.push_str("    <marker>\n");
        element(
            &mut xml,
            6,
            "name",
            &first_non_empty(&[text(marker, "label"), "M".into()]),
        );
        number_element(&mut xml, 6, "in", frame);
        number_element(&mut xml, 6, "out", -1);
        xml.push_str("    </marker>\n");
    }
    xml.push_str("    <media>\n      <video>\n        <format>\n");
    xml.push_str("          <samplecharacteristics>\n");
    push_rate(&mut xml, 12, &settings.sequence_rate);
    number_element(&mut xml, 12, "width", settings.width);
    number_element(&mut xml, 12, "height", settings.height);
    element(&mut xml, 12, "anamorphic", "FALSE");
    element(&mut xml, 12, "pixelaspectratio", "square");
    element(&mut xml, 12, "fielddominance", &settings.field_dominance);
    xml.push_str("          </samplecharacteristics>\n        </format>\n");
    render_video_track(
        &mut xml,
        main_items,
        assets,
        &file_ids,
        &mut defined_files,
        settings,
    )?;
    if !cover_items.is_empty() {
        render_video_track(
            &mut xml,
            cover_items,
            assets,
            &file_ids,
            &mut defined_files,
            settings,
        )?;
    }
    xml.push_str("      </video>\n      <audio>\n");
    number_element(&mut xml, 8, "numOutputChannels", settings.audio_channels);
    xml.push_str("        <format><samplecharacteristics>");
    xml.push_str(&format!(
        "<depth>16</depth><samplerate>{}</samplerate>",
        settings.sample_rate
    ));
    xml.push_str("</samplecharacteristics></format>\n");
    for channel in 1..=settings.audio_channels {
        xml.push_str("        <track>\n");
        for (index, item) in main_items.iter().enumerate() {
            render_audio_clipitem(&mut xml, item, index, channel, assets, &file_ids)?;
        }
        element(&mut xml, 10, "enabled", "TRUE");
        element(&mut xml, 10, "locked", "FALSE");
        xml.push_str("        </track>\n");
    }
    xml.push_str("      </audio>\n    </media>\n  </sequence>\n</xmeml>\n");
    Ok(xml)
}

fn render_video_track(
    xml: &mut String,
    items: &[TimelineItem],
    assets: &HashMap<String, MediaAsset>,
    file_ids: &HashMap<String, String>,
    defined_files: &mut HashSet<String>,
    settings: &ExportSettings,
) -> Result<(), String> {
    xml.push_str("        <track>\n");
    for item in items {
        let asset = assets
            .get(&item.clip_id)
            .ok_or_else(|| format!("Nedostaje asset '{}'.", item.clip_id))?;
        let file_id = file_ids
            .get(&item.clip_id)
            .ok_or_else(|| format!("Nedostaje XML file ID '{}'.", item.clip_id))?;
        xml.push_str(&format!(
            "          <clipitem id=\"{}\">\n",
            xml_escape(&item.id)
        ));
        element(xml, 12, "name", &item.name);
        element(xml, 12, "enabled", "TRUE");
        number_element(xml, 12, "duration", item.source_out.max(item.source_in + 1));
        push_rate(xml, 12, &item.source_rate);
        number_element(xml, 12, "start", item.start);
        number_element(xml, 12, "end", item.end);
        number_element(xml, 12, "in", item.source_in);
        number_element(xml, 12, "out", item.source_out);
        if defined_files.insert(item.clip_id.clone()) {
            render_file(xml, 12, file_id, asset, settings);
        } else {
            xml.push_str(&format!(
                "            <file id=\"{}\"/>\n",
                xml_escape(file_id)
            ));
        }
        xml.push_str("            <sourcetrack><mediatype>video</mediatype></sourcetrack>\n");
        xml.push_str("          </clipitem>\n");
    }
    element(xml, 10, "enabled", "TRUE");
    element(xml, 10, "locked", "FALSE");
    xml.push_str("        </track>\n");
    Ok(())
}

fn render_audio_clipitem(
    xml: &mut String,
    item: &TimelineItem,
    index: usize,
    channel: i64,
    assets: &HashMap<String, MediaAsset>,
    file_ids: &HashMap<String, String>,
) -> Result<(), String> {
    let asset = assets
        .get(&item.clip_id)
        .ok_or_else(|| format!("Nedostaje asset '{}'.", item.clip_id))?;
    let file_id = file_ids
        .get(&item.clip_id)
        .ok_or_else(|| format!("Nedostaje XML file ID '{}'.", item.clip_id))?;
    xml.push_str(&format!(
        "          <clipitem id=\"a{}-{}\">\n",
        channel,
        index + 1
    ));
    element(xml, 12, "name", &asset.name);
    element(xml, 12, "enabled", "TRUE");
    number_element(xml, 12, "duration", item.source_out.max(item.source_in + 1));
    push_rate(xml, 12, &item.source_rate);
    number_element(xml, 12, "start", item.start);
    number_element(xml, 12, "end", item.end);
    number_element(xml, 12, "in", item.source_in);
    number_element(xml, 12, "out", item.source_out);
    xml.push_str(&format!(
        "            <file id=\"{}\"/>\n",
        xml_escape(file_id)
    ));
    xml.push_str("            <sourcetrack><mediatype>audio</mediatype>");
    xml.push_str(&format!(
        "<trackindex>{channel}</trackindex></sourcetrack>\n"
    ));
    xml.push_str("          </clipitem>\n");
    Ok(())
}

fn render_file(
    xml: &mut String,
    indent: usize,
    file_id: &str,
    asset: &MediaAsset,
    settings: &ExportSettings,
) {
    let pad = " ".repeat(indent);
    let rate = normalize_rate(asset.fps);
    let duration = seconds_to_frames(asset.duration_sec, rate.fps).max(1);
    xml.push_str(&format!("{pad}<file id=\"{}\">\n", xml_escape(file_id)));
    element(xml, indent + 2, "name", &asset.name);
    element(xml, indent + 2, "pathurl", &file_url(&asset.path));
    push_rate(xml, indent + 2, &rate);
    number_element(xml, indent + 2, "duration", duration);
    xml.push_str(&format!("{pad}  <timecode>\n"));
    push_rate(xml, indent + 4, &rate);
    number_element(xml, indent + 4, "frame", 0);
    element(xml, indent + 4, "string", "00:00:00:00");
    element(xml, indent + 4, "displayformat", "NDF");
    xml.push_str(&format!("{pad}  </timecode>\n"));
    xml.push_str(&format!("{pad}  <media>\n{pad}    <video>\n"));
    xml.push_str(&format!("{pad}      <samplecharacteristics>\n"));
    push_rate(xml, indent + 8, &rate);
    number_element(xml, indent + 8, "width", settings.width);
    number_element(xml, indent + 8, "height", settings.height);
    element(xml, indent + 8, "anamorphic", "FALSE");
    element(xml, indent + 8, "pixelaspectratio", "square");
    element(xml, indent + 8, "fielddominance", &settings.field_dominance);
    xml.push_str(&format!("{pad}      </samplecharacteristics>\n"));
    xml.push_str(&format!("{pad}    </video>\n{pad}    <audio>\n"));
    xml.push_str(&format!(
        "{pad}      <samplecharacteristics><depth>16</depth><samplerate>{}</samplerate></samplecharacteristics>\n",
        settings.sample_rate
    ));
    number_element(xml, indent + 6, "channelcount", settings.audio_channels);
    xml.push_str(&format!(
        "{pad}    </audio>\n{pad}  </media>\n{pad}</file>\n"
    ));
}

fn normalize_rate(fps: f64) -> Rate {
    let fps = if fps.is_finite() && fps > 0.0 {
        fps
    } else {
        25.0
    };
    let ntsc = (fps - 29.97).abs() < 0.02 || (fps - 59.94).abs() < 0.02;
    Rate {
        fps,
        timebase: fps.round().max(1.0) as i64,
        ntsc,
    }
}

fn push_rate(xml: &mut String, indent: usize, rate: &Rate) {
    let pad = " ".repeat(indent);
    xml.push_str(&format!(
        "{pad}<rate><timebase>{}</timebase><ntsc>{}</ntsc></rate>\n",
        rate.timebase,
        if rate.ntsc { "TRUE" } else { "FALSE" }
    ));
}

fn element(xml: &mut String, indent: usize, name: &str, value: &str) {
    xml.push_str(&format!(
        "{}<{name}>{}</{name}>\n",
        " ".repeat(indent),
        xml_escape(value)
    ));
}

fn number_element(xml: &mut String, indent: usize, name: &str, value: i64) {
    xml.push_str(&format!("{}<{name}>{value}</{name}>\n", " ".repeat(indent)));
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn number(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(value_as_f64).unwrap_or(0.0)
}

fn positive_f64(value: &Value, key: &str) -> Option<f64> {
    value
        .get(key)
        .and_then(value_as_f64)
        .filter(|number| number.is_finite() && *number > 0.0)
}

fn frame_value(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(value_as_i64)
}

fn value_as_f64(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|raw| raw.parse().ok()))
}

fn value_as_i64(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number.round() as i64))
        .or_else(|| value.as_str().and_then(|raw| raw.parse().ok()))
}

fn seconds_to_frames(seconds: f64, fps: f64) -> i64 {
    if !seconds.is_finite() || !fps.is_finite() || fps <= 0.0 {
        0
    } else {
        (seconds.max(0.0) * fps).round() as i64
    }
}

fn first_non_empty(values: &[String]) -> String {
    values
        .iter()
        .find(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or_default()
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn file_url(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    let absolute = if normalized.starts_with('/') {
        normalized
    } else {
        format!("/{normalized}")
    };
    format!("file://localhost{}", percent_encode_path(&absolute))
}

fn percent_encode_path(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~' | '/' | ':') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn safe_filename(value: &str) -> String {
    let name: String = value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let name = name.trim_matches('_');
    if name.is_empty() {
        "projekt".into()
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_url_is_resolve_compatible_and_xml_safe() {
        let url = file_url(Path::new(r"C:\Media Folder\č test.mov"));
        assert_eq!(url, "file://localhost/C:/Media%20Folder/%C4%8D%20test.mov");
        assert_eq!(xml_escape("A & <B>"), "A &amp; &lt;B&gt;");
    }

    #[test]
    fn render_contains_resolve_tracks_and_source_in_out() {
        let settings = ExportSettings {
            sequence_name: "Test & Resolve".into(),
            sequence_rate: normalize_rate(25.0),
            width: 1920,
            height: 1080,
            field_dominance: "none".into(),
            audio_channels: 2,
            sample_rate: 48_000,
        };
        let mut assets = HashMap::new();
        assets.insert(
            "clip_a".into(),
            MediaAsset {
                name: "clip_a.mov".into(),
                path: PathBuf::from(r"C:\Media\clip_a.mov"),
                duration_sec: 20.0,
                fps: 25.0,
            },
        );
        let main = vec![TimelineItem {
            id: "v1-1".into(),
            clip_id: "clip_a".into(),
            name: "Izjava".into(),
            start: 0,
            end: 100,
            source_in: 50,
            source_out: 150,
            source_rate: normalize_rate(25.0),
        }];
        let cover = vec![TimelineItem {
            id: "v2-1".into(),
            clip_id: "clip_a".into(),
            name: "Pokrivalica".into(),
            start: 25,
            end: 75,
            source_in: 200,
            source_out: 250,
            source_rate: normalize_rate(25.0),
        }];
        let xml = render_xmeml(&settings, &assets, &main, &cover, &[], 100).unwrap();
        assert!(xml.contains("<!DOCTYPE xmeml>"));
        assert!(xml.contains("<name>Test &amp; Resolve</name>"));
        assert!(xml.contains("<clipitem id=\"v1-1\">"));
        assert!(xml.contains("<clipitem id=\"v2-1\">"));
        assert!(xml.contains("<clipitem id=\"a1-1\">"));
        assert!(xml.contains("<clipitem id=\"a2-1\">"));
        assert!(xml.contains("<in>50</in>"));
        assert!(xml.contains("<out>150</out>"));
        assert!(xml.contains("file://localhost/C:/Media/clip_a.mov"));
    }
}
