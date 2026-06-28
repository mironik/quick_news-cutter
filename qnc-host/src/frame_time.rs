pub const DEFAULT_FPS: f64 = 25.0;
pub const DEFAULT_DURATION_MARKS_SEC: [f64; 3] = [3.0, 5.0, 7.0];

pub fn normalize_fps(raw: f64) -> f64 {
    if raw.is_finite() && raw > 0.0 {
        raw
    } else {
        DEFAULT_FPS
    }
}

pub fn seconds_to_frame(seconds: f64, fps: f64) -> i64 {
    let fps = normalize_fps(fps);
    (seconds.max(0.0) * fps).round() as i64
}

pub fn frame_to_seconds(frame: i64, fps: f64) -> f64 {
    let fps = normalize_fps(fps);
    (frame.max(0) as f64) / fps
}

pub fn snap_seconds_to_frame(seconds: f64, fps: f64) -> f64 {
    frame_to_seconds(seconds_to_frame(seconds, fps), fps)
}

pub fn duration_frames(in_seconds: f64, out_seconds: f64, fps: f64) -> i64 {
    let in_frame = seconds_to_frame(in_seconds, fps);
    let out_frame = seconds_to_frame(out_seconds, fps);
    (out_frame - in_frame).max(0)
}

pub fn seconds_frames_label_from_frames(frames: i64, fps: f64) -> String {
    let fps = normalize_fps(fps).round().max(1.0) as i64;
    let frames = frames.max(0);
    let seconds = frames / fps;
    let rem = frames % fps;
    format!("{seconds}:{rem:02}")
}

pub fn duration_color_key_from_frames(frames: i64, fps: f64) -> &'static str {
    let fps = normalize_fps(fps);
    let seconds = (frames.max(0) as f64) / fps;
    if seconds < DEFAULT_DURATION_MARKS_SEC[0] {
        "under_3"
    } else if seconds < DEFAULT_DURATION_MARKS_SEC[1] {
        "under_5"
    } else if seconds < DEFAULT_DURATION_MARKS_SEC[2] {
        "under_7"
    } else {
        "over_7"
    }
}

pub fn seconds_to_timecode(seconds: f64, fps: f64) -> String {
    let fps_norm = normalize_fps(fps);
    let total = seconds_to_frame(seconds, fps_norm);
    frame_to_timecode(total, fps_norm)
}

pub fn frame_to_timecode(frame: i64, fps: f64) -> String {
    let fps_norm = normalize_fps(fps);
    let fps_int = fps_norm.round().max(1.0) as i64;
    let total = frame.max(0);
    let frames = total % fps_int;
    let total_sec = total / fps_int;
    let ss = total_sec % 60;
    let mm = (total_sec / 60) % 60;
    let hh = total_sec / 3600;
    format!("{hh:02}:{mm:02}:{ss:02}:{frames:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_seconds_and_frames() {
        assert_eq!(
            seconds_frames_label_from_frames(seconds_to_frame(3.84, 25.0), 25.0),
            "3:21"
        );
        assert_eq!(seconds_to_timecode(3.84, 25.0), "00:00:03:21");
        assert_eq!(frame_to_timecode(96, 25.0), "00:00:03:21");
    }

    #[test]
    fn snaps_to_frame_boundaries() {
        assert_eq!(seconds_to_frame(1.021, 25.0), 26);
        assert_eq!(snap_seconds_to_frame(1.021, 25.0), 1.04);
    }

    #[test]
    fn assigns_default_duration_color_keys() {
        assert_eq!(duration_color_key_from_frames(50, 25.0), "under_3");
        assert_eq!(duration_color_key_from_frames(100, 25.0), "under_5");
        assert_eq!(duration_color_key_from_frames(150, 25.0), "under_7");
        assert_eq!(duration_color_key_from_frames(200, 25.0), "over_7");
    }
}
