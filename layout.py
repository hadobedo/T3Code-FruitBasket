import os
import sys

sys.path.insert(0, os.path.join(os.environ["FRUITBASKET"],"sdk/layout"))
from phonekit import App, look
from phonekit.portrait import screen

app = App(
    name="T3 Code",
    slug="t3reader",
    version="0.1.1",
    author="FruitBasket",
    description="Chat, review pull requests and check usage with T3 Code on your PC",
    glyph="APP_ICON_CONTACTS_SMALL",
    icon=os.path.join(os.environ["T3_SOURCE"], "assets/prod/black-ios-1024.png"),
    header=False,
    **look.app_args(),
)
# T3_OWNED=1 (make owned: RN_SETTLE=1, FB_OWNED_PORTRAIT=1, its own build
# folder) adds the experimental 512 x 1024 owned squares over the same 384 x 640
# pictures. The default build never has them.
# circle=True: Circle goes back a step like Left (reader.jsx's circleBack) and
# still leaves the app on the chat list and the first screens.
screen(app, high_resolution=True, owned=os.environ.get("T3_OWNED") == "1", circle=True)
app.main()
