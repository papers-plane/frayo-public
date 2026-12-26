"""Synthetic QA. Only the purpose-created PostgreSQL cluster is accepted."""
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import threading
from uuid import UUID, uuid4, uuid5

from botocore.exceptions import ClientError
from botocore.response import StreamingBody
from fastapi import HTTPException
from PIL import Image
import pytest
from starlette.requests import Request
import uvicorn

from api import admin_releases, db, editorial, main, uploads, visitor
from api.manifest import Manifest

from test_cancel_intent import cluster  # noqa: F401


def document(photo):
    return dict(id="site", version=1, title="Studio QA", home="gallery",
                media=[dict(id=str(photo), alt="QA image")],pages=[
        dict(id="gallery", title="摄影专题",mode="Gallery",template="Darkroom",slug="photos",
             blocks=[dict(id="photos",version=1,kind="photos",layout="Grid",shots=[
                 dict(id=str(photo),style=dict(fit="cover",ratio="3:2"),mobile=dict(fit="contain"))])]),
        dict(id="blog", title="模型手记",mode="Blog",published=True,template="Technical Tutorial",
             slug="post",category="模型",tags=["摄影"],cover=str(photo),blocks=[
                 dict(id="text",version=1,kind="text",text="合成片",rich=dict(type="doc",content=[
                     dict(type="paragraph",content=[dict(type="text",text="合成片")]),
                     dict(type="table",content=[dict(type="tableRow",content=[dict(type="tableCell",content=[
                         dict(type="paragraph",content=[dict(type="text",text="参数")])])])])])),
                 dict(id="detail",version=1,kind="photos",shots=[dict(id=str(photo))])])])


def payload(site, gallery, photo, library, body, rev=0, audience="public"):
    digest=sha256(body).hexdigest()
    return dict(schemaVersion=5, audience=audience, expectedGalleryRevision=rev,
        clientReleaseId=uuid4(),siteId=site,galleryId=gallery,creative=document(photo),
        parts=[dict(sha256=digest,bytes=len(body),width=300,height=200,mime="image/jpeg")],
        items=[dict(id=photo,libraryBindingId=library,caption="QA",tags=[],
                    renditions=dict(display=digest,thumbnail=digest,full=digest))])


def project(path, library):
    """Test-only compiler from a frozen, explicitly selected synthetic Studio export."""
    assert path.name=="Studio.json" and path.stat().st_size < 48*1024*1024
    doc=json.loads(path.read_text(encoding="utf-8-sig"))
    ids, blobs, parts, items, media={}, {}, [], [], []
    for image in doc["media"]:
        prefix="data:image/jpeg;base64,"
        assert image["src"].startswith(prefix)
        jpeg=b64decode(image["src"][len(prefix):],validate=True)
        key=str(uuid5(library,sha256(jpeg).hexdigest()))
        ids[image["id"]]=key
        views={}
        with Image.open(BytesIO(jpeg),formats=["JPEG"]) as source:
            assert source.width*source.height <= 4_000_000
            for role,bound in (("full",2560),("display",1280),("thumbnail",480)):
                copy=source.convert("RGB")
                copy.thumbnail((bound,bound),Image.Resampling.LANCZOS)
                copy.info.clear()
                buf=BytesIO()
                copy.save(buf,format="JPEG",quality=86)
                content=buf.getvalue()
                assert len(content)<=uploads.SINGLE_MAX
                digest=sha256(content).hexdigest()
                views[role]=digest
                if digest not in blobs:
                    blobs[digest]=content
                    parts.append(dict(sha256=digest,bytes=len(content),mime="image/jpeg",width=copy.width,height=copy.height))
        media.append(dict(id=key,alt=image["alt"]))
        items.append(dict(id=key,libraryBindingId=library,caption=image["alt"],tags=[],renditions=views))
    doc["media"]=media
    for obj in [doc,*doc["pages"]]:
        for field in ("cover","logo"):
            if field in obj:
                obj[field]=ids[obj[field]]
        for block in obj.get("blocks",[]):
            for shot in block.get("shots",[]):
                shot["id"]=ids[shot["id"]]
    return dict(creative=doc,items=items,parts=parts),blobs


def test_scope_and_version(monkeypatch):
    monkeypatch.delenv("FRAYO_CREATIVE_READER_DIR",raising=False)
    assert 5 not in main.capabilities()["manifestVersions"]
    valid=payload(uuid4(),uuid4(),uuid4(),uuid4(),b"abc")
    encode=lambda x:json.dumps(x,default=str)
    Manifest.model_validate_json(encode(valid))
    for mutation in [
        lambda v:v.update(schemaVersion=3),
        lambda v:v["creative"]["media"][0].update(src="file:///local"),
        lambda v:v["creative"]["pages"][1].update(published=False),
        lambda v:v["creative"]["pages"][1].update(draft=True),
        lambda v:v["creative"]["pages"][1].update(cover=str(uuid4())),
        lambda v:v["creative"]["pages"][0]["blocks"][0].update(target="other"),
        lambda v:v["creative"]["pages"][1]["blocks"][0].update(rich={"type":"script"}),
        lambda v:v["creative"]["pages"][1]["blocks"][0]["rich"]["content"][0]["content"][0].update(
            marks=[{"type":"link","attrs":{"href":"javascript:bad"}}]),
    ]:
        changed=json.loads(encode(valid))
        mutation(changed)
        with pytest.raises(ValueError):
            Manifest.model_validate_json(encode(changed))
    valid.pop("creative")
    v4=dict(valid,schemaVersion=4,page=dict(title="QA",description="",templateId="Story",rendererVersion=1,
                                          coverPhotoId=valid["items"][0]["id"],columns=3,gap=8,focus=[50],wide=[False]))
    Manifest.model_validate_json(encode(v4))
    for version in (2,3):
        Manifest.model_validate_json(encode(dict(valid,schemaVersion=version)))


class Storage:
    """In-memory test substitute for S3 only. Verification and derivative processing are real."""
    def __init__(self):
        self.data={}

    def put_object(self, Key, Body, **kw):
        self.data[Key]=Body

    def head_object(self, Key, **kw):
        if Key not in self.data:
            raise ClientError({"Error":{"Code":"404"}},"HeadObject")
        meta=dict(ContentLength=len(self.data[Key]), ContentType="image/jpeg", ETag=sha256(self.data[Key]).hexdigest())
        assert kw.get("IfMatch",meta["ETag"])==meta["ETag"]
        return meta

    def get_object(self, Key, **kw):
        body=self.data[Key]
        return dict(**self.head_object(Key,**kw),Body=StreamingBody(BytesIO(body),len(body)))

    def close(self):
        pass


def request(name="",token=""):
    return Request({"type":"http","method":"GET","headers":[(b"cookie",f"{name}={token}".encode())]})


def denied(call):
    with pytest.raises(HTTPException) as exc:
        call()
    assert exc.value.status_code in (403,404,409)


def test_release(cluster, monkeypatch, tmp_path):
    from media_worker import ledger, processor
    reader=os.environ.get("FRAYO_CREATIVE_READER_DIR")
    if not reader:
        (tmp_path/"assets").mkdir()
        (tmp_path/"index.html").write_text("QA")
        monkeypatch.setenv("FRAYO_CREATIVE_READER_DIR",str(tmp_path))
    assert main.capabilities()["creativeSiteVersion"]==1
    storage=Storage()
    for module in (uploads,processor,editorial,visitor):
        monkeypatch.setattr(module,"visitor_storage_client" if module is visitor else "storage_client",lambda:(storage,"isolated"))
    image=BytesIO()
    Image.new("RGB",(300,200),(10,90,150)).save(image,"JPEG")
    body=image.getvalue()
    site, gallery, photo, library=(uuid4() for _ in range(4))
    ids={role:uuid4() for role in ("owner","publisher","reviewer","viewer")}
    tokens={role:secrets.token_hex(32) for role in ids}
    auth={role:"Bearer "+value for role,value in tokens.items()}
    cookies={role:secrets.token_urlsafe(32) for role in ids}
    friend=request("frayo_visitor",cookies["viewer"])
    guest=request()
    with db.connect() as conn:
        conn.execute("INSERT INTO site(id,upload_budget_bytes) VALUES (%s,32000000)",(site,))
        for role,account in ids.items():
            conn.execute("INSERT INTO account VALUES (%s)",(account,))
            conn.execute("INSERT INTO site_member VALUES (%s,%s,%s)",(site,account,role))
            conn.execute("INSERT INTO device_token VALUES (%s,%s,%s,now()+interval '1 hour',NULL)",
                         (sha256(tokens[role].encode()).digest(),site,account))
            conn.execute("INSERT INTO web_account VALUES (%s,%s,%s,%s,true)",(account,role,b"na",b"na"))
            conn.execute("INSERT INTO web_session VALUES (%s,%s,now()+interval '1 hour',%s)",
                         (sha256(cookies[role].encode()).digest(),account,"visitor" if role=="viewer" else "admin"))
        conn.execute("INSERT INTO friend_grant VALUES (%s,%s,NULL)",(site,ids["viewer"]))
        conn.execute("INSERT INTO paired_device(id,account_id,label,token_hash,expires_at) VALUES (%s,%s,'qa',%s,now()+interval '1 hour')",
                     (uuid4(),ids["owner"],sha256(tokens["owner"].encode()).digest()))
        conn.execute("INSERT INTO library_binding(site_id,id,owner_id,local_library_id) VALUES (%s,%s,%s,%s)",(site,library,ids["owner"],uuid4()))
        conn.execute("INSERT INTO gallery(site_id,id,slug) VALUES (%s,%s,'qa')",(site,gallery))
        conn.execute("INSERT INTO gallery_library(site_id,gallery_id,library_id) VALUES (%s,%s,%s)",(site,gallery,library))

    def publish(revision,release,action="publish"):
        return editorial.change_publication(site,gallery,editorial.PublicationRequest(
            action=action,expectedRevision=revision,releaseId=release,operationId=uuid4()),auth["owner" if action=="unpublish" else "publisher"])

    sample=os.getenv("FRAYO_QA_CREATIVE_SITE")
    original_title="Studio QA 0"
    def generate(rev,audience="public"):
        nonlocal original_title
        data=payload(site,gallery,photo,library,body,rev,audience)
        data["creative"]["title"]+=" "+str(rev)
        blobs={sha256(body).hexdigest():body}
        if sample and rev==0:
            compiled,blobs=project(Path(sample),library)
            data.update(compiled)
            original_title=data["creative"]["title"]
        raw=json.dumps(data,default=str).encode()
        status,receipt=main.save_release(site,gallery,auth["owner"],raw,sha256(raw).hexdigest())
        assert status==201
        release=receipt["id"]
        for digest, content in blobs.items():
            receipt=uploads.store_single(uploads.UploadScope(site,gallery,release,digest,auth["owner"]),content)
        assert receipt["state"]=="pending_review"
        review=editorial.ReviewRequest(decision="approve",manifestSha256=receipt["manifestSha256"])
        details=admin_releases.release_detail(request("frayo_admin",cookies["reviewer"]),site,gallery,release)
        assert details["creative"].title==data["creative"]["title"]
        denied(lambda:editorial.review_release(site,gallery,release,review,auth["owner"]))
        editorial.review_release(site,gallery,release,review,auth["reviewer"])
        denied(lambda:publish(rev,release))
        with db.connect() as conn:
            jobs=conn.execute("SELECT id FROM media_job WHERE release_id=%s",(release,)).fetchall()
        for index,row in enumerate(jobs):
            job_id=row["id"]
            queue_id=rev*300+index+1
            with db.connect() as conn:
                conn.execute("UPDATE media_job SET procrastinate_job_id=%s WHERE id=%s",(queue_id,job_id))
            job=ledger.claim(job_id,queue_id)
            source,error=ledger.inputs(job,tmp_path)
            assert not error
            stage=tmp_path/str(job_id)
            stage.mkdir()
            result=processor.derive(source,stage,engine="pillow")
            ledger.finish(job,tmp_path,stage,result=result)
        assert publish(rev,release)["revision"]==rev+1
        return release

    def site_view(rev,who=guest):
        return visitor.creative_site(who,site,gallery,rev)

    def media(rev,who=guest):
        return visitor.media(who,site,gallery,rev,photo,"full")

    first=generate(0)
    assert site_view(1)["title"]==original_title
    if reader and os.getenv("FRAYO_CREATIVE_SCREENSHOTS"):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            server=uvicorn.Server(uvicorn.Config(main.app,log_level="error",access_log=False))
            thread=threading.Thread(target=server.run,kwargs={"sockets":[sock]},daemon=True)
            thread.start()
            try:
                subprocess.run(["node","tests/storage/creative_reader.mjs",str(sock.getsockname()[1]),str(site),str(gallery)],check=True,timeout=45)
            finally:
                server.should_exit=True
                thread.join(5)
    snapshot=site_view(1)
    stored_items=dict(storage.data)
    cluster(restore_copy=True)
    storage.data=stored_items
    assert site_view(1)==snapshot
    for medium in snapshot["media"]:
        source=visitor.media(guest,site,gallery,1,UUID(medium["id"]),"full")
        assert source.status_code==200
        source.background.func()
    generate(1)
    assert site_view(2)["title"]=="Studio QA 1"
    denied(lambda:media(1))
    publish(2,first,"rollback")
    assert site_view(3)["title"]==original_title
    assert site_view(3)["pages"]==snapshot["pages"]
    publish(3,None,"unpublish")
    denied(lambda:site_view(4))
    publish(4,first,"rollback")
    assert site_view(5)["title"]==original_title
    admin_releases.withdraw(request("frayo_admin",cookies["owner"]),site,gallery,first,admin_releases.Withdrawal(reason="QA"))
    denied(lambda:publish(6,first,"rollback"))
    denied(lambda:media(5))
    with db.connect() as conn:
        conn.execute("UPDATE gallery SET audience='friends' WHERE id=%s",(gallery,))
    generate(6,"friends")
    denied(lambda:site_view(7))
    assert site_view(7,friend)["title"]=="Studio QA 6"
    response=media(7,friend)
    assert response.status_code==200
    response.background.func()
    with db.connect() as conn:
        conn.execute("UPDATE friend_grant SET revoked_at=now() WHERE site_id=%s",(site,))
    denied(lambda:visitor.gallery_summary(friend,site,gallery))
    denied(lambda:site_view(7,friend))
    denied(lambda:media(7,friend))
    denied(lambda:media(1,friend))
    with db.connect() as conn:
        conn.execute("UPDATE gallery SET audience='private',active=false WHERE id=%s",(gallery,))
    denied(lambda:site_view(7,friend))
    denied(lambda:media(7,friend))
