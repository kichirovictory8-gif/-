"""認証まわりのコマンド（server.py の --set-password / --devices / --revoke-devices / --reset-passcode / --registration）。

アプリを終了した状態で実行する（起動中のアプリは設定を覚えているため、変更が反映されない）。
入出力は引数で差し替えられる（テスト用）。パスワードは画面に表示しない（getpass）。
"""
from __future__ import annotations

import getpass

from . import auth as auth_mod
from . import lan


def set_password(a: auth_mod.CloudAuth, ask_secret=None, out=print) -> int:
    ask_secret = ask_secret or getpass.getpass
    out(f"クラウドモードのパスワードを設定します（{a.MIN_LENGTH}文字以上。文章のような長い合言葉がおすすめです）。")
    out("入力した文字は画面に表示されません。")
    pw = ask_secret("新しいパスワード: ")
    try:
        a.check_strength(pw)
    except ValueError as e:
        out(str(e))
        return 1
    if ask_secret("もう一度入力してください: ") != pw:
        out("2回の入力が一致しません。設定していません。")
        return 1
    n = a.set_password(pw)
    out("パスワードを設定しました（ハッシュ値だけを保存しています）。")
    if n:
        out(f"登録済みの {n} 台の端末はログアウトしました。新しいパスワードで入り直してください。")
    return 0


def devices(a: auth_mod.TokenAuth, out=print) -> int:
    items = a.list_sessions()
    if not items:
        out("登録済みの端末はありません")
    for i, s in enumerate(items, start=1):
        out(f"  {i:>2}. {s['name']}  登録 {s['created_at']}  最終利用 {s['last_used']}  期限 {s['expires_at']}")
    return 0


def revoke_devices(a: auth_mod.TokenAuth, ask=input, out=print) -> int:
    n = len(a.list_sessions())
    if not n:
        out("登録済みの端末はありません")
        return 0
    if ask(f"登録済みの {n} 台の端末をすべて解除します。よろしければ yes と入力してください: ").strip().lower() != "yes":
        out("取りやめました")
        return 1
    a.revoke_all()
    out(f"{n} 台の端末の登録を解除しました。使うときはもう一度パスコード（パスワード）を入力してください。")
    return 0


def reset_passcode(a: lan.LanAuth, out=print) -> int:
    code = a.reissue_passcode()
    out(f"登録用パスコードを再発行しました: {code}")
    out("登録済みの端末はそのまま使えます。新しく登録する端末で、このパスコードを入力してください。")
    return 0


def registration(a: lan.LanAuth, value: str, out=print) -> int:
    on = value == "on"
    a.set_registration(on)
    out("新しい端末の登録を再開しました。" if on else
        "新しい端末の登録を止めました（登録済みの端末はそのまま使えます）。再開は --registration on。")
    return 0
