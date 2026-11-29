"""Compile author-owned pictures into native Defold resources."""
import hashlib
import json
import io
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave


def audio_metadata(data, extension):
    """Validate the same input bytes before editor writes and native export."""
    try:
        if extension.lower() == ".wav":
            with wave.open(io.BytesIO(data), "rb") as audio:
                channels, rate = audio.getnchannels(), audio.getframerate()
                frames, width = audio.getnframes(), audio.getsampwidth()
                if channels not in (1, 2) or width not in (1, 2) or audio.getcomptype() != "NONE":
                    raise ValueError("WAV must be mono/stereo 8-bit or 16-bit PCM")
                if rate <= 0 or frames <= 0:
                    raise ValueError("WAV sample rate and frame count must be positive")
                if len(audio.readframes(frames)) != frames * channels * width:
                    raise ValueError("WAV sample data is truncated")
                duration = frames / rate
        elif extension.lower() == ".ogg":
            at, ended = 0, False
            while at < len(data):
                if len(data) - at < 27 or data[at:at + 5] != b"OggS\0":
                    raise ValueError("OGG page header is invalid or truncated")
                segments = data[at + 26]
                header = at + 27 + segments
                if header > len(data):
                    raise ValueError("OGG page segments are truncated")
                end = header + sum(data[at + 27:header])
                if end > len(data):
                    raise ValueError("OGG page data is truncated")
                ended = bool(data[at + 5] & 4)
                at = end
            if not ended:
                raise ValueError("OGG end-of-stream page is missing")
            probe = shutil.which("ffprobe")
            if not probe:
                raise ValueError("OGG validation requires ffprobe")
            with tempfile.TemporaryDirectory(prefix="ironmoon-audio-check-") as directory:
                source = Path(directory) / "input.ogg"
                source.write_bytes(data)
                result = subprocess.run([probe, "-v", "error", "-show_entries",
                    "format=duration:stream=codec_type,codec_name,channels,sample_rate", "-of", "json", str(source)],
                    capture_output=True, text=True, check=True, timeout=15)
                metadata = json.loads(result.stdout)
            streams = metadata.get("streams", [])
            if len(streams) != 1 or streams[0].get("codec_type") != "audio" or streams[0].get("codec_name") != "vorbis":
                raise ValueError("OGG must contain one Vorbis audio stream")
            channels, rate = streams[0].get("channels"), int(streams[0].get("sample_rate", 0))
            if channels not in (1, 2) or rate <= 0:
                raise ValueError("OGG audio channels or sample rate are invalid")
            duration = float(metadata.get("format", {}).get("duration", 0))
        else:
            raise ValueError("Audio format must be WAV or OGG Vorbis")
        if not 0 < duration < 86400:
            raise ValueError("Audio duration must be between 0 and 86400 seconds")
        return {"version": 1, "valid": True, "duration": duration, "channels": channels, "sample_rate": rate}
    except (wave.Error, EOFError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        raise ValueError(f"Invalid {extension.upper()} audio: {error}") from error


def sources(project, category):
    """Share discovery and stable IDs between the editor and the converter."""
    folder = project / ("img/pictures" if category == "pictures" else "audio/" + category)
    extensions = {".png"} if category == "pictures" else {".wav", ".ogg"}
    for source in sorted(folder.rglob("*")) if folder.is_dir() else []:
        if not source.is_file() or source.suffix.lower() not in extensions:
            continue
        relative = source.relative_to(folder).as_posix()
        stem = source.relative_to(folder).with_suffix("").as_posix()
        name = stem if category == "pictures" else category + "/" + stem
        identity = relative if category == "pictures" else name
        prefix = "picture_" if category == "pictures" else "audio_"
        yield source, name, prefix + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]


def pictures(importer):
    catalog, names, atlas = {}, {}, []
    for source, name, key in sources(importer.project, "pictures"):
        source = importer.path(str(source.relative_to(importer.project)))
        image = importer.read_image(source)
        if image.width > 8192 or image.height > 8192:
            raise ValueError(f"Picture is too large: {source.name}")
        output = importer.output / (key + ".png")
        from import_rpgmaker_maps import encoded
        importer.files[output] = encoded(image)
        url = "/" + output.relative_to(importer.root).as_posix()
        catalog[key] = {"texture":"reactor_images","animation":key,"source":url,"width":image.width,"height":image.height}
        if name.casefold() in {existing.casefold() for existing in names}:
            raise ValueError(f"Ambiguous picture name: {name}")
        names[name] = key
        atlas.append(f'animations {{ id: "{key}" images {{ image: {json.dumps(url)} }} playback: PLAYBACK_NONE fps: 1 }}')
    if not atlas:
        atlas.append('animations { id: "empty" images { image: "/assets/world_presentation/black_reference.png" } playback: PLAYBACK_NONE fps: 1 }')
    importer.files[importer.output / "pictures.atlas"] = "\n".join(atlas) + "\nextrude_borders: 0\n"
    importer.bindings["pictures"] = names
    importer.content["pictures"] = catalog


def sounds(importer):
    catalog,names,components={},{},[]
    for category in ("bgm","bgs","me","se"):
        for source,name,key in sources(importer.project,category):
            source=importer.path(str(source.relative_to(importer.project)))
            data=source.read_bytes()
            importer.image_sources[source]=hashlib.sha256(data).hexdigest()
            try:
                duration = audio_metadata(data, source.suffix)["duration"]
            except ValueError as error:
                raise ValueError(f"{source.relative_to(importer.project)}: {error}") from error
            if name.casefold() in {existing.casefold() for existing in names}:
                raise ValueError(f"Ambiguous audio formats: {name}")
            output=importer.output/(key+source.suffix.lower())
            importer.files[output]=data
            url="/"+output.relative_to(importer.root).as_posix()
            catalog[key]={"source":url,"duration":duration}
            names[name]=key
            sound=importer.output/(key+".sound")
            importer.files[sound]=f'sound: {json.dumps(url)}\nlooping: 0\ngroup: "master"\n'
            component=f'components {{ id: "sound" component: "/{sound.relative_to(importer.root).as_posix()}" }}\n'
            components.append(f'embedded_instances {{ id: "{key}" data: {json.dumps(component)} }}')
    importer.files[importer.output/"sound_catalog.collection"]='name: "reactor_sound_catalog"\n'+"\n".join(components)+"\n"
    importer.files[importer.output/"sound_catalog.collectionfactory"]='prototype: "/'+(importer.output/"sound_catalog.collection").relative_to(importer.root).as_posix()+'"\n'
    importer.bindings["sounds"]=names
    importer.content["sounds"]=catalog


if __name__ == "__main__":
    import argparse
    import sys
    parser = argparse.ArgumentParser(description="Read-only audio byte validation, without map conversion.")
    parser.add_argument("--check-audio", choices=[".wav", ".ogg"], required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(audio_metadata(sys.stdin.buffer.read(), args.check_audio)))
    except ValueError as error:
        parser.exit(1, str(error) + "\n")
